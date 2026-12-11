/**
 * Builds that reuse what they transformed before (Rollup's and Rolldown's watch mode,
 * esbuild's `rebuild()`) and files a module's output depends on although no read names
 * them: a constant a key is, an interface a helper takes, a `Pick<>` alias, a
 * re-exported constant argument, a union of field names; and modules that appear in the
 * project or leave it without being imported by the bundle (see the Vite plugin's
 * `deps.ts`, whose project these tests share).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as esbuild from 'esbuild';
import { watch as rolldownWatch } from 'rolldown';
import { watch as rollupWatch, type Plugin as RollupPlugin } from 'rollup';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '@nogql/compiler';
import nogqlEsbuild from '../src/esbuild.ts';
import nogqlRolldown from '../src/rolldown.ts';
import nogqlRollup from '../src/rollup.ts';
import { depsProject, describeFailure, documentsIn, eventually, holds, membershipSteps, scratch, typeSteps } from '../../vite-plugin/test/deps.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const steps = [...typeSteps, ...membershipSteps];
const entries = ['queries', 'provider', 'list', 'contact', 'reader', 'badge'];
const files: Record<string, string> = { queries: 'queries.ts', provider: 'provider.tsx', list: 'list.ts', contact: 'contact.ts', reader: 'reader.tsx', badge: 'badge.ts' };
const external = (id: string) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0');

/** Rollup reads neither TypeScript nor imports without extensions. */
const typescript: RollupPlugin = {
  name: 'typescript',
  resolveId(source, importer) {
    if (!importer || !source.startsWith('.')) return null;
    const base = join(dirname(importer), source);
    return ['.ts', '.tsx', '.js'].map((extension) => base + extension).find((file) => existsSync(file)) ?? null;
  },
  transform(code, id) {
    if (!/\.tsx?$/.test(id)) return null;
    const result = esbuild.transformSync(code, { loader: id.endsWith('.tsx') ? 'tsx' : 'ts', jsx: 'automatic', format: 'esm', sourcemap: true });
    return { code: result.code, map: result.map };
  },
};

/** Watcher events of Rollup and Rolldown. */
interface Watcher {
  on(event: 'event', listener: (event: { code: string; error?: unknown; result?: { close(): Promise<void> | void } }) => void): unknown;
  on(event: 'change', listener: (id: string) => void): unknown;
  close(): Promise<void> | void;
}

/**
 * The code of the last build, the error of the watcher, whether it is between builds, the
 * files the watcher said changed and how many changes it reported, how many it had
 * reported when the last build started (that build read every file changed by then), and
 * the builds that ended: how many changes each had read and its code.
 */
interface State {
  code: string;
  failure: unknown;
  idle: boolean;
  changed: Set<string>;
  changes: number;
  started: number;
  builds: { started: number; code: string }[];
}

const newState = (): State => ({ code: '', failure: undefined, idle: false, changed: new Set(), changes: 0, started: 0, builds: [] });

function listen(watcher: Watcher, state: State): void {
  watcher.on('event', (event) => {
    if (event.code === 'START') (state.idle = false), (state.started = state.changes);
    if (event.code === 'END') (state.idle = true), state.builds.push({ started: state.started, code: state.code });
    if (event.code === 'ERROR') state.failure = event.error;
    void event.result?.close();
  });
  watcher.on('change', (id) => {
    state.changed.add(id);
    state.changes++;
  });
}

/** The files of the project, as the watcher names them. */
function sources(root: string): string[] {
  const src = join(root, 'src');
  return readdirSync(src).map((name) => join(src, name));
}

/**
 * Waits until the watcher watches every file of the project: writes each again, as it is,
 * until the watcher reports it, then waits for the build that follows. Rollup's watcher
 * (chokidar) adds the files of a build after the build ends, Rolldown's soon after: an edit
 * before that goes unseen. And a file event of the copy the project was made from can come
 * late, once the watcher runs, and start a build of its own.
 */
async function watching(root: string, state: State): Promise<void> {
  const files = sources(root);
  state.changed.clear();
  const seen = () => !!state.failure || files.every((file) => state.changed.has(file));
  while (!seen()) {
    for (const file of files) if (!state.changed.has(file)) writeFileSync(file, readFileSync(file));
    await eventually(seen, 250);
  }
  const changes = state.changes;
  expect(await eventually(() => !!state.failure || (state.started >= changes && state.idle))).toBe(true);
}

function capture(state: State) {
  return {
    name: 'capture',
    generateBundle(_: unknown, bundle: Record<string, { type: string; code?: string }>) {
      state.code = Object.values(bundle).map((chunk) => chunk.code ?? '').join('\n');
    },
  };
}

/**
 * Applies each step, once the watcher watches the files, and waits for the first build
 * that read the files after a change it reported since: that build has the document the
 * step expects, not a later one. A step whose document stays the same (`same`) waits for
 * its build too, so the next step does not land in the middle of it. `touch`: while no
 * build comes, touch the project's directory every 250 ms, for a watcher that can miss a
 * file that appears or leaves until the directory changes again.
 */
async function watches(root: string, state: State, touch = false): Promise<void> {
  expect(await eventually(() => state.idle || !!state.failure, 60_000)).toBe(true);
  for (const step of steps) {
    await watching(root, state);
    if (state.failure) throw state.failure;
    const changes = state.changes;
    step.apply(root);
    const first = () => state.builds.find((build) => build.started > changes);
    const built = () => !!state.failure || !!first();
    let touches = 0;
    if (touch) while (!(await eventually(built, 250)) && touches < 80) touches++, utimesSync(join(root, 'src'), new Date(), new Date());
    expect(await eventually(built), `a build after: ${step.name} (directory touched ${touches} times)`).toBe(true);
    if (state.failure) throw state.failure;
    const documents = documentsIn(first()!.code);
    expect(holds(step, documents), describeFailure(step, documents)).toBe(true);
  }
}

describe.each<BackendName>(['typescript', 'tsrs'])('what a compiled module depends on, on %s', (backend) => {
  const config = { schema: 'schema.graphql', backend };
  const input = (root: string) => Object.fromEntries(entries.map((name) => [name, join(root, 'src', files[name]!)]));

  it('Rollup watch mode', { timeout: compileLimit(10) }, async () => {
    const root = depsProject(`rollup-${backend}`);
    const state = newState();
    const watcher = rollupWatch({
      input: input(root),
      external,
      plugins: [nogqlRollup({ root, config }), typescript, capture(state)],
      output: { dir: join(root, 'dist'), format: 'esm' },
      // Rollup's chokidar listens to FSEvents on macOS: with other processes writing many
      // files, fseventsd reported no edit for seconds, and each step waited that long (95 s
      // in all). Chokidar also drops an FSEvents change that comes within 50 ms of the last
      // one of the file, and the events of a stream fseventsd asks to rescan. Polling sees
      // an edit within its interval whatever else the machine does.
      watch: { chokidar: { usePolling: true, interval: 50 } },
    }) as unknown as Watcher;
    listen(watcher, state);
    try {
      // Polling, chokidar reads a directory once per change of it, and the read it holds
      // back while another runs can be lost: a module created under load was never
      // reported (60 s), until the directory changed again.
      await watches(root, state, true);
    } finally {
      await watcher.close();
    }
  });

  it('Rolldown watch mode', { timeout: compileLimit(9) }, async () => {
    const root = depsProject(`rolldown-${backend}`);
    const state = newState();
    const watcher = rolldownWatch({
      cwd: root,
      input: input(root),
      external,
      transform: { jsx: 'react-jsx' },
      plugins: [nogqlRolldown({ root, config }), capture(state)],
      output: { dir: join(root, 'dist'), format: 'esm' },
      // FSEvents too (see Rollup's): an edit went unseen for 20 s.
      watch: { watcher: { usePolling: true, pollInterval: 50 } },
    }) as unknown as Watcher;
    listen(watcher, state);
    try {
      await watches(root, state);
    } finally {
      await watcher.close();
    }
  });

  it('esbuild context().rebuild()', { timeout: compileLimit(2) }, async () => {
    const root = depsProject(`esbuild-${backend}`);
    const context = await esbuild.context({
      absWorkingDir: root,
      entryPoints: entries.map((name) => `src/${files[name]}`),
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      outdir: 'dist',
      write: false,
      packages: 'external',
      plugins: [nogqlEsbuild({ config })],
      logLevel: 'silent',
    });
    try {
      const rebuild = async () => (await context.rebuild()).outputFiles!.map((file) => file.text).join('\n');
      await rebuild();
      for (const step of steps) {
        step.apply(root);
        const documents = documentsIn(await rebuild());
        expect(holds(step, documents), describeFailure(step, documents)).toBe(true);
      }
    } finally {
      await context.dispose();
    }
  });

  it('esbuild context().watch() follows unbundled readers without an explicit rebuild', async () => {
    const root = depsProject(`esbuild-native-watch-${backend}`);
    const tsconfigFile = join(root, 'tsconfig.json');
    const tsconfig = JSON.parse(readFileSync(tsconfigFile, 'utf8'));
    tsconfig.include.push('app/screens');
    writeFileSync(tsconfigFile, JSON.stringify(tsconfig));
    const directory = join(root, 'src', 'screens');
    mkdirSync(directory);
    const reader = join(directory, 'reader.ts');
    const incidental = join(directory, 'incidental.ts');
    writeFileSync(incidental, 'export const placeholder = true;');
    const read = (field: string, source = '..') => `import type { Client } from '@urql/core';
import { connect } from '${source}/graphql';
import { viewer } from '${source}/queries';
export async function read(client: Client) { return (await connect(client).fetch(viewer))?.${field}; }
`;

    let viewer = '';
    let errors: esbuild.Message[] = [];
    async function expectFields(present: string, absent?: string) {
      const has = (field: string) => new RegExp(`\\b${field}\\b`).test(viewer);
      const matches = () => has(present) && (!absent || !has(absent));
      const finished = await eventually(() => errors.length > 0 || matches());
      expect(errors).toEqual([]);
      expect(finished, viewer).toBe(true);
    }
    const context = await esbuild.context({
      absWorkingDir: root, entryPoints: ['src/queries.ts'], bundle: true, format: 'esm',
      write: false, packages: 'external', logLevel: 'silent',
      plugins: [nogqlEsbuild({ config }), {
        name: 'capture',
        setup(build) {
          build.onEnd((result) => {
            errors = result.errors;
            viewer = documentsIn(result.outputFiles?.[0]?.text ?? '').viewer;
          });
        },
      }],
    });
    try {
      await context.watch();
      await expectFields('name', 'avatar');
      writeFileSync(reader, read('avatar'));
      await expectFields('avatar');
      writeFileSync(incidental, read('handle'));
      await expectFields('handle');
      rmSync(reader);
      await expectFields('handle', 'avatar');
      const futureRoot = join(root, 'app', 'screens');
      mkdirSync(futureRoot, { recursive: true });
      writeFileSync(join(futureRoot, 'reader.ts'), read('avatar', '../../src'));
      await expectFields('avatar');
    } finally {
      await context.dispose();
    }
  });
});
