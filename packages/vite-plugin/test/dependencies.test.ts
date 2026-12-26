/**
 * A module's compiled output depends on every file the type checker consults for it
 * and for the modules whose reads its operations hold, not only on the modules it
 * spreads fragments of; and on the files the tsconfig says the project has. Each step
 * of `deps.ts` changes one document by editing a file no read names, or by adding or
 * removing a module nothing imports: the session, the Vite dev server, `vite build
 * --watch` and Vitest (watch mode, and runs that share the module cache on disk) must
 * each hand out the new document. Every watcher polls (`watching.ts`): the steps test what
 * the tools do with a change, not when the machine reports it.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { BuildSession, type BackendName } from '@tactiql/compiler';
import { build, createServer } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import tactiql from '../src/index.ts';
import {
  depsProject,
  describeFailure,
  documentsIn,
  documentsSent,
  eventually,
  holds,
  membershipSteps,
  scratch,
  typeSteps,
  type Operation,
  type Step,
} from './deps.ts';
import { pollingEnv, projectFiles, viteBuildWatch, viteWatch, watched } from './watching.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const steps = [...typeSteps, ...membershipSteps];
/** The module each operation is in. */
const owners: Record<Operation, string> = { viewer: 'queries.ts', provider: 'provider.tsx', todos: 'list.ts' };
/** What a browser or a bundle loads: the operations and their readers. */
const loaded = ['queries.ts', 'provider.tsx', 'list.ts', 'contact.ts', 'reader.tsx', 'badge.ts'];
const entries = loaded.map((file) => `src/${file}`);
const external = (id: string) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0');

/**
 * The backend each tool's test runs on: one, alternating across the tools, so both meet the
 * steps. The session's own test, which every tool asks, runs on both. What a tool does with
 * a change does not depend on the backend: the session hands it to the checker the same way
 * whichever tool reported it, and the compiler's edit matrix (`editMatrixCut.test.ts`)
 * compares the session's compiles with cold builds on both backends.
 */
const backendOf = {
  dev: 'typescript',
  race: 'tsrs',
  buildWatch: 'tsrs',
  vitestWatch: 'typescript',
  vitestRun: 'tsrs',
} as const satisfies Record<string, BackendName>;

describe.each<BackendName>(['typescript', 'tsrs'])('what a compiled module depends on, on %s', (backend) => {
  const config = { schema: 'schema.graphql', backend };
  /** Whether the test runs on this backend (`backendOf`). */
  const on = (test: keyof typeof backendOf) => backendOf[test] === backend;

  it('the session reports exactly the modules whose output a change alters', { timeout: compileLimit(2) }, async () => {
    const root = depsProject(`session-${backend}`);
    const src = (file: string) => join(root, 'src', file);
    const session = new BuildSession({ config });
    await session.start(root, { serve: false, production: false });
    try {
      const outputs = new Map(
        loaded.map((file) => [file, session.transform(src(file), readFileSync(src(file), 'utf8'))?.code]),
      );
      for (const step of steps) {
        step.apply(root);
        const affected = session.rebuild().map((file) => file.slice(root.length + 5));
        // What each module compiles to now: the ones that differ are the ones to report.
        const differ: string[] = [];
        for (const file of loaded) {
          const code = session.transform(src(file), readFileSync(src(file), 'utf8'))?.code;
          if (code !== outputs.get(file)) differ.push(file);
          outputs.set(file, code);
        }
        expect(affected, step.name).toEqual(differ.sort());
        const documents = documentsIn(outputs.get(owners[step.operation])!);
        expect(holds(step, documents), describeFailure(step, documents)).toBe(true);
      }
    } finally {
      session.close();
    }
  });

  it.runIf(on('dev'))(
    'the dev server serves the new document, and keeps modules whose output did not change',
    { timeout: compileLimit(2) },
    async () => {
      const root = depsProject(`dev-${backend}`);
      /** The modules the plugin tells the dev server to update, for each changed file. */
      const updates = new Map<string, Set<string>>();
      const server = await createServer({
        root,
        configFile: false,
        logLevel: 'silent',
        appType: 'custom',
        plugins: [
          tactiql({ config }),
          {
            name: 'updates',
            hotUpdate({ file, modules }) {
              const named = updates.get(file) ?? new Set();
              for (const module of modules) if (module.file) named.add(module.file);
              updates.set(file, named);
            },
          },
        ],
        server: { middlewareMode: true, ws: false, watch: viteWatch },
        optimizeDeps: { noDiscovery: true, include: [] },
      });
      // An edit before the watcher has the file is never reported (see `watched`).
      expect(await watched(server.watcher, projectFiles(root))).toBe(true);
      const documents = async (step: Step) =>
        documentsIn((await server.transformRequest(`/src/${owners[step.operation]}`))!.code);
      try {
        for (const file of loaded) await server.transformRequest(`/src/${file}`);
        for (const step of steps) {
          step.apply(root);
          let last = await documents(step);
          const ok = await eventually(async () => holds(step, (last = await documents(step))));
          expect(ok, describeFailure(step, last)).toBe(true);
          // The interface only the declaration of the helper it calls imports: the reader's
          // own output is what it was, and the plugin does not have the dev server compile it again.
          if (step === typeSteps[2]) {
            expect([...(updates.get(join(root, 'src', 'shown.ts')) ?? [])]).toEqual([join(root, 'src', 'queries.ts')]);
          }
        }
      } finally {
        await server.close();
      }
    },
  );

  it.runIf(on('race'))(
    'the dev server does not keep a transform that started before a change it was told of',
    { timeout: compileLimit(1) },
    async () => {
      const root = depsProject(`dev-race-${backend}`);
      const list = join(root, 'src', 'list.ts');
      const row = join(root, 'src', 'row.ts');
      let told = false;
      /** Holds the transform of the module after tactiql compiled it, until released. */
      let gate: { reached: boolean; release(): void; released: Promise<void> } | undefined;
      const server = await createServer({
        root,
        configFile: false,
        logLevel: 'silent',
        appType: 'custom',
        plugins: [
          tactiql({ config }),
          {
            name: 'gate',
            async transform(_, id) {
              if (id !== list || !gate) return;
              gate.reached = true;
              await gate.released;
            },
            hotUpdate({ file, modules }) {
              if (file === row && modules.some((module) => module.file === list)) told = true;
            },
          },
        ],
        server: { middlewareMode: true, ws: false, watch: viteWatch },
        optimizeDeps: { noDiscovery: true, include: [] },
      });
      // An edit before the watcher has the file is never reported (see `watched`).
      expect(await watched(server.watcher, projectFiles(root))).toBe(true);
      const graph = server.environments.client.moduleGraph;
      try {
        for (const file of loaded) await server.transformRequest(`/src/${file}`);
        // A request of the module compiles it, and is still on its way when the change comes.
        graph.invalidateModule(graph.getModuleById(list)!);
        let release = () => {};
        const released = new Promise<void>((resolve) => (release = resolve));
        gate = { reached: false, release, released };
        const request = server.transformRequest('/src/list.ts');
        expect(await eventually(() => gate!.reached)).toBe(true);
        steps.find((step) => step.name.startsWith('a Pick<>'))!.apply(root);
        expect(await eventually(() => told)).toBe(true);
        gate.release();
        gate = undefined;
        await request;
        // What that request compiled is from before the change: the next one gets the new document.
        expect(documentsIn((await server.transformRequest('/src/list.ts'))!.code).todos).toMatch(/\bdone\b/);
      } finally {
        gate?.release();
        await server.close();
      }
    },
  );

  // A vite build, a change and the rebuild it watches for: 3.1 s user + sys CPU alone on tsrs (Dec 21).
  it.runIf(on('buildWatch'))('vite build --watch builds the new document', { timeout: compileLimit(4) }, async () => {
    const root = depsProject(`build-watch-${backend}`);
    let code = '';
    let failure: unknown;
    // The watcher watches the files of a build once it ends.
    let idle = false;
    let builds = 0;
    /** The files the watcher reported. */
    const changed = new Set<string>();
    const watcher = (await build({
      root,
      configFile: false,
      logLevel: 'silent',
      mode: 'development',
      plugins: [
        tactiql({ config }),
        {
          name: 'capture',
          generateBundle(_, bundle) {
            code = Object.values(bundle)
              .map((chunk) => (chunk.type === 'chunk' ? chunk.code : ''))
              .join('\n');
          },
        },
      ],
      build: {
        watch: viteBuildWatch,
        write: false,
        minify: false,
        lib: { entry: entries, formats: ['es'] },
        rollupOptions: { external },
      },
    })) as unknown as {
      on(
        event: 'event',
        listener: (event: { code: string; error?: unknown; result?: { close(): Promise<void> } }) => void,
      ): void;
      on(event: 'change', listener: (id: string) => void): void;
      close(): Promise<void>;
    };
    watcher.on('change', (id) => void changed.add(id));
    watcher.on('event', (event) => {
      if (event.code === 'START') {
        idle = false;
        builds++;
      }
      if (event.code === 'END') idle = true;
      if (event.code === 'ERROR') failure = event.error;
      void event.result?.close();
    });
    try {
      expect(await eventually(() => idle || !!failure, 60_000)).toBe(true);
      // A polling watcher takes a file's state when it starts watching it, soon after a build
      // ends: an edit before that goes unseen. Each module is saved again, as it is, until the
      // watcher reports it, and then the build that follows ends.
      const watching = async () => {
        const files = projectFiles(root).filter((file) => file.startsWith(join(root, 'src', '/')));
        changed.clear();
        const before = builds;
        const seen = () => !!failure || files.every((file) => changed.has(file));
        while (!seen()) {
          for (const file of files) if (!changed.has(file)) writeFileSync(file, readFileSync(file));
          await eventually(seen, 250);
        }
        expect(await eventually(() => !!failure || (builds > before && idle))).toBe(true);
      };
      for (const step of steps) {
        await watching();
        step.apply(root);
        const ok = await eventually(() => !!failure || (idle && holds(step, documentsIn(code))));
        if (!failure) await eventually(() => idle);
        if (failure) throw failure;
        expect(ok, describeFailure(step, documentsIn(code))).toBe(true);
      }
    } finally {
      await watcher.close();
    }
  });

  describe('Vitest, in child processes', () => {
    const vitest = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
    /** The environment of a Vitest of its own, not a worker of this one. */
    const environment = () => {
      const env: NodeJS.ProcessEnv = {};
      for (const [key, value] of Object.entries(process.env))
        if (!/^(VITEST|TEST|NODE_ENV$|FORCE_COLOR$)/.test(key)) env[key] = value;
      return { ...env, ...pollingEnv, NO_COLOR: '1', CI: '1' };
    };
    const project = (name: string) => {
      const root = depsProject(name);
      writeFileSync(join(root, 'tactiql.config.ts'), `export default ${JSON.stringify(config)};\n`);
      return root;
    };
    /** The runs the project's spec logged: the documents it sent, and what the reads returned. */
    const runs = (
      root: string,
    ): { sent: string[]; contact: unknown; badge: unknown; list: unknown; rendered: unknown }[] => {
      const file = join(root, 'documents.log');
      return existsSync(file)
        ? readFileSync(file, 'utf8')
            .split('\n')
            .slice(0, -1)
            .map((line) => JSON.parse(line))
        : [];
    };
    const documentsOf = (run: { sent: string[] }) => documentsSent(run.sent);

    it.runIf(on('vitestWatch'))(
      'reruns the tests in watch mode with the new documents',
      async () => {
        const root = project(`vitest-watch-${backend}`);
        let output = '';
        const child: ChildProcess = spawn(process.execPath, [vitest, '--watch'], {
          cwd: root,
          env: environment(),
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        child.stdout!.on('data', (chunk) => void (output += chunk));
        child.stderr!.on('data', (chunk) => void (output += chunk));
        try {
          expect(await eventually(() => runs(root).length > 0, 90_000), output).toBe(true);
          for (const step of steps) {
            const before = runs(root).length;
            step.apply(root);
            // No output changes: no test runs again, and the last run still holds.
            const ok = step.same
              ? holds(step, documentsOf(runs(root).at(-1)!))
              : await eventually(
                  () =>
                    runs(root)
                      .slice(before)
                      .some((run) => holds(step, documentsOf(run))),
                  30_000,
                );
            expect(ok, `${describeFailure(step, documentsOf(runs(root).at(-1)!))}\n${output}`).toBe(true);
          }
        } finally {
          child.kill();
        }
      },
      compileLimit(7),
    );

    it.runIf(on('vitestRun'))(
      'runs, sharing the module cache on disk, with the new documents',
      () => {
        const root = project(`vitest-run-${backend}`);
        const run = () => {
          const result = spawnSync(process.execPath, [vitest, 'run'], {
            cwd: root,
            env: environment(),
            encoding: 'utf8',
          });
          expect(result.status, result.stdout + result.stderr).toBe(0);
          return runs(root).at(-1)!;
        };
        run();
        expect(existsSync(join(root, '.vitest-cache'))).toBe(true);
        // Each run is a process of its own, whose session compiles every module cold: what the
        // cache on disk can get wrong is the key (a digest of the output, `BuildSession.cacheKey`),
        // the same for every kind of step. A file no read names, and a module that enters the
        // project and leaves it, test it; every kind of step is the session test's above.
        for (const step of [typeSteps[0]!, ...membershipSteps]) {
          step.apply(root);
          const last = run();
          expect(holds(step, documentsOf(last)), describeFailure(step, documentsOf(last))).toBe(true);
          // Every read was in the document it was sent with.
          expect(JSON.stringify(last), JSON.stringify(last)).not.toContain('"error"');
        }
      },
      compileLimit(13),
    );
  });
});
