/**
 * The shared compiler of a Turbopack build (`the shared compiler of a Turbopack build`): one
 * compiler process and type checker for every loader worker of `next build` and `next dev`. What
 * a killed build or a restarted `next dev` leaves behind (nothing), the same modules, documents
 * and snapshot as with a compiler in each worker, the generated schema module written back, the
 * persisted manifest written whole, and a module's error said byte for byte.
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { isCall } from '@tactiql/next/loader';
import { expect, it } from 'vitest';
import { compileLimit } from '../../../../vitest.shared';
import { ADDED, addRoute, addUnchecked, AVATAR_48 } from './fixtures';
import { alive, build, COMPILING, edit, env, JOURNAL, journal, leftoversIn, nextBin, parentOf, root, serve, step, tactiqlBin, temporaryDir, testName, TIMINGS, traced, treeOf, unjournal, until, untilProgress, visit, writesOwed } from './harness';

/** What `next build` says of the modules that failed to compile, without what differs from run to run (times). */
function compileErrorsOf(output: string): string {
  const lines = output.split('\n');
  const start = lines.findIndex((line) => /Failed to compile|Build error occurred|build failed/i.test(line));
  return lines.slice(Math.max(start, 0)).filter((line) => !/\b\d+(\.\d+)?\s?m?s\b/.test(line)).join('\n').trim();
}

/** The tests of the describe 'the shared compiler of a Turbopack build'. */
export function sharedCompiler(): void {
  it('a build whose process is killed (SIGKILL) leaves no compiler process, type checker, socket or directory behind', { timeout: compileLimit(5) }, async () => {
    const distDir = '.next-e2e-shared-killed';
    const trace = join(JOURNAL, 'shared-killed-trace.jsonl');
    rmSync(trace, { force: true });
    const temporary = temporaryDir();
    const child = spawn(process.execPath, [nextBin, 'build'], { cwd: root, env: env(distDir, { env: { TACTIQL_NEXT_LOADER_TRACE: trace, TMPDIR: temporary } }), stdio: 'ignore' });
    const exited = new Promise((resolve) => child.once('exit', resolve));
    let tree: number[] = [];
    try {
      await until(() => child.exitCode !== null || traced(trace).some(isCall), 120_000, () => 'the build compiled no module');
      expect(child.exitCode, 'the build still runs').toBeNull();
      const [first] = traced(trace).filter(isCall);
      tree = treeOf(child.pid!);
      // A worker that compiles on its own is the build's child; the compiler process is a worker's.
      const workers = tree.filter((pid) => parentOf(pid) === child.pid);
      expect(workers, "the build's workers").not.toContain(first!.pid);
      child.kill('SIGKILL');
      await exited;
      // Once the build is gone (this test took its exit), no compile of its can start.
      const before = traced(trace).filter(isCall).length;
      await until(() => !alive(first!.pid) && !(first!.checker !== undefined && alive(first!.checker)), compileLimit(2), () => `the compiler process (${alive(first!.pid) ? 'alive' : 'ended'}) or its checker (${first!.checker !== undefined && alive(first!.checker) ? 'alive' : 'ended'}) outlived the killed build`);
      // What the compiler process did for the killed build since: at most the compile it was in (a
      // compile blocks it), none of the requests that waited for it.
      expect(traced(trace).filter(isCall).length - before, 'compiles that ended after the build was killed').toBeLessThanOrEqual(1);
      expect(leftoversIn(temporary)).toEqual([]);
    } finally {
      // The build's loader workers, which a killed build leaves to end on their own.
      for (const pid of tree.filter(alive)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
      rmSync(temporary, { recursive: true, force: true });
      rmSync(join(root, distDir), { recursive: true, force: true });
    }
  });

  it('next dev restarted by a change of next.config.ts: the old compiler process ends with the old server and the new server starts its own; none is left once next dev stops', { timeout: compileLimit(16) }, async () => {
    const trace = join(JOURNAL, 'shared-dev-trace.jsonl');
    rmSync(trace, { force: true });
    const temporary = temporaryDir();
    const calls = () => traced(trace).filter(isCall);
    const server = await serve('dev', 'turbopack', '.next-e2e-shared-dev', { env: { TACTIQL_NEXT_LOADER_TRACE: trace, TMPDIR: temporary } });
    let config: { restore(): void } | undefined;
    try {
      expect((await fetch(`${server.url}/`)).status).toBe(200);
      expect(new Set(calls().map((call) => call.checker)), "the checkers of next dev's first server").toHaveLength(1);
      const before = calls().at(-1)!;
      config = edit('next.config.ts', 'agentRules: false,', "agentRules: false, // the shared compiler's test: next dev restarts");
      await untilProgress(async () => {
        await fetch(`${server.url}/`).catch(() => {});
        return calls().some((call) => call.pid !== before.pid);
      }, server.output, COMPILING);
      await until(() => !alive(before.pid) && !(before.checker !== undefined && alive(before.checker)), 15_000, () => "the old server's compiler process or its checker outlived it");
      // The old server's last lines may come after the new one's first.
      const newer = calls().filter((call) => call.pid !== before.pid);
      expect(new Set(newer.map((call) => call.checker)), "the checkers of next dev's new server").toHaveLength(1);
      const after = newer.at(-1)!;
      expect(after.checker).not.toBe(before.checker);
      await server.stop();
      await until(() => !alive(after.pid) && !(after.checker !== undefined && alive(after.checker)), 15_000, () => 'the compiler process or its checker outlived next dev');
      expect(leftoversIn(temporary)).toEqual([]);
    } finally {
      config?.restore();
      await server.stop();
      rmSync(temporary, { recursive: true, force: true });
    }
  });

  it("next dev: the same edits (a route added, its reader edited, then removed) give the same modules, documents and snapshot with the shared compiler as with each worker's own", { timeout: compileLimit(68) }, async () => {
    const file = 'tactiql.operations.graphql';
    const committed = readFileSync(join(root, file), 'utf8');
    const reader = join(root, ADDED, 'Reader.tsx');
    // A size no operation of the app reads: todoById already reads 64 (Avatar.tsx).
    const EDITED = 'avatar(size: 96)';
    /** What a run served after each edit, once its compiles settled: each route's document, each module's last output, the snapshot. */
    const run = async (shared: '0' | '1') => {
      const distDir = `.next-e2e-shared-edits-${shared}`;
      const trace = join(JOURNAL, `shared-edits-trace-${shared}.jsonl`);
      rmSync(join(root, distDir), { recursive: true, force: true });
      rmSync(trace, { force: true });
      writeFileSync(join(root, file), committed);
      const route = addRoute();
      route.remove();
      const server = await step(`next dev (shared ${shared}) ready`, () => serve('dev', 'turbopack', distDir, { env: { TACTIQL_NEXT_SHARED_COMPILER: shared, TACTIQL_NEXT_LOADER_TRACE: trace, TACTIQL_E2E_SNAPSHOT: '1' } }));
      const states: { step: string; documents: Record<string, string | undefined>; outputs: Record<string, string | undefined>; snapshot: string }[] = [];
      /**
       * Waits until the routes send the documents `asked` describes and every process that compiled wrote the snapshot
       * after its last call that scheduled a write. What it saw goes to the timings journal each time it changes, so a
       * run cut off (a sleep, a kill) still says what the wait was at; a timeout says it too.
       */
      const settled = (name: string, paths: string[], asked: string, served: (documents: Record<string, string | undefined>) => boolean) =>
        step(`next dev (shared ${shared}) ${name}`, async () => {
          let documents: Record<string, string | undefined> = {};
          let saw = 'nothing yet';
          const see = (now: string) => {
            if (now !== saw) appendFileSync(TIMINGS, `${new Date().toISOString()} ${testName()}next dev (shared ${shared}) ${name}: saw ${now}\n`);
            saw = now;
          };
          await untilProgress(async () => {
            try {
              documents = {};
              const routes: string[] = [];
              for (const path of paths) {
                const visited = await visit(server, path);
                documents[path] = visited.document;
                const avatars = visited.document?.match(/avatar\(size: \d+\)/g)?.join(', ') ?? 'no avatar';
                routes.push(`${path} ${visited.status} ${visited.document === undefined ? 'without a document' : `with ${avatars}`}`);
              }
              const owed = writesOwed(traced(trace));
              const ok = served(documents);
              see(`${routes.join('; ')}; ${ok ? 'as asked' : 'not as asked'}; ${owed}`);
              return ok && owed === 'the snapshot written';
            } catch (error) {
              see(`a visit failed: ${(error as Error).message}`);
              return false;
            }
          }, server.output, COMPILING).catch((error: Error) => {
            throw new Error(`waited for ${asked}, and the snapshot written after the last call that scheduled a write; saw ${saw}. ${error.message}`);
          });
          const outputs: Record<string, string | undefined> = {};
          for (const call of traced(trace).filter(isCall)) outputs[relative(root, call.file)] = call.output;
          states.push({ step: name, documents, outputs, snapshot: readFileSync(join(root, file), 'utf8') });
        });
      try {
        await settled('started', ['/todos/t1'], "/todos/t1's document", (documents) => documents['/todos/t1'] !== undefined);
        addRoute();
        // Both routes fetch todoById: each sends the new document (Turbopack compiles a route's modules again when it is asked for).
        await settled('a route added', ['/todos/t1', '/added'], `/added's and /todos/t1's documents the same, with ${AVATAR_48}`, (documents) => !!documents['/added']?.includes(AVATAR_48) && documents['/todos/t1'] === documents['/added']);
        writeFileSync(reader, readFileSync(reader, 'utf8').replace('size: 48', 'size: 96'));
        await settled('its reader edited', ['/todos/t1', '/added'], `/added's and /todos/t1's documents the same, with ${EDITED} and without ${AVATAR_48}`, (documents) => !!documents['/added']?.includes(EDITED) && !documents['/added'].includes(AVATAR_48) && documents['/todos/t1'] === documents['/added']);
        route.remove();
        await settled('its reader removed', ['/todos/t1'], `/todos/t1's document without ${EDITED}`, (documents) => !documents['/todos/t1']?.includes(EDITED));
        expect(server.output()).not.toMatch(/TACTIQL\d+/);
      } finally {
        route.remove();
        await server.stop();
      }
      // Kept as soon as the run ends: a run cut off before the comparison still leaves what each mode served.
      writeFileSync(join(JOURNAL, `shared-edits-states-${shared}.json`), JSON.stringify(states, null, 1));
      return { states, checkers: new Set(traced(trace).filter(isCall).map((call) => call.checker)).size };
    };
    journal(file);
    try {
      const shared = await run('1');
      const own = await run('0');
      // Two modes indeed: one checker for every worker, and one for each.
      expect(shared.checkers).toBe(1);
      expect(own.checkers).toBeGreaterThan(1);
      expect(shared.states.map((state) => state.step)).toEqual(['started', 'a route added', 'its reader edited', 'its reader removed']);
      // Step by step: a difference names the step it is in.
      for (const [index, state] of shared.states.entries()) expect(state, `${state.step}: the shared compiler's against each worker's own`).toEqual(own.states[index]);
    } finally {
      unjournal(file);
      for (const shared of ['0', '1']) rmSync(join(root, `.next-e2e-shared-edits-${shared}`), { recursive: true, force: true });
    }
  });

  it.each(['0', '1'])('next dev (TACTIQL_NEXT_SHARED_COMPILER=%s): the generated schema module deleted: the loader writes it back, and the routes answer as before, also once it is written back again with the same bytes', { timeout: compileLimit(19) }, async (shared) => {
    const generated = 'src/graphql.ts';
    const bytes = readFileSync(join(root, generated));
    const distDir = `.next-e2e-shared-generated-${shared}`;
    const trace = join(JOURNAL, `shared-generated-trace-${shared}.jsonl`);
    rmSync(trace, { force: true });
    rmSync(join(root, distDir), { recursive: true, force: true });
    const server = await serve('dev', 'turbopack', distDir, { env: { TACTIQL_NEXT_SHARED_COMPILER: shared, TACTIQL_NEXT_LOADER_TRACE: trace } });
    const ROUTES = ['/', '/todos/t1'];
    const answers = async () => Promise.all(ROUTES.map(async (path) => {
      const response = await fetch(server.url + path);
      const text = await response.text();
      return `${path} ${response.status}${response.status === 200 ? '' : `: ${/tactiql: [^<\n]*/.exec(text)?.[0] ?? text.slice(0, 200)}`}`;
    }));
    const ok = ROUTES.map((path) => `${path} 200`);
    journal(generated);
    try {
      expect(await answers()).toEqual(ok);
      const calls = traced(trace).filter(isCall).length;
      rmSync(join(root, generated));
      // The loader ran after it went, and wrote it back.
      await untilProgress(async () => {
        await answers();
        return traced(trace).filter(isCall).length > calls && existsSync(join(root, generated));
      }, server.output, COMPILING);
      expect(readFileSync(join(root, generated))).toEqual(bytes);
      // As an editor's undo or a git checkout writes it.
      rmSync(join(root, generated));
      writeFileSync(join(root, generated), bytes);
      let last: string[] = [];
      await untilProgress(async () => JSON.stringify((last = await answers())) === JSON.stringify(ok), server.output, COMPILING).catch((error: Error) => {
        throw new Error(`the routes answered ${JSON.stringify(last)}; ${error.message}`);
      });
    } finally {
      unjournal(generated);
      await server.stop();
      rmSync(join(root, distDir), { recursive: true, force: true });
    }
  });

  it("next build with a compiler in each worker (TACTIQL_NEXT_SHARED_COMPILER=0) writes the persisted manifest whole, though each worker that compiled exits with the build: the same file as tactiql persist writes", { timeout: compileLimit(20) }, async () => {
    // With the shared compiler, "next build and next start (turbopack)" holds the same. Each worker
    // writes the whole manifest after a compile that has operations, before it answers: none is
    // left to the closing of its session as the worker exits.
    const distDir = '.next-e2e-shared-manifest-0';
    const manifest = 'persisted-operations.json';
    rmSync(join(root, manifest), { force: true });
    try {
      await build('turbopack', distDir, { TACTIQL_NEXT_SHARED_COMPILER: '0' });
      const written = readFileSync(join(root, manifest), 'utf8');
      const persist = spawnSync(process.execPath, [tactiqlBin, 'persist', join(root, distDir, 'persist.json')], { cwd: root, encoding: 'utf8' });
      expect(persist.status, persist.stderr).toBe(0);
      expect(written).toBe(readFileSync(join(root, distDir, 'persist.json'), 'utf8'));
      expect(readFileSync(join(root, distDir, 'tactiql', manifest), 'utf8')).toBe(written);
    } finally {
      rmSync(join(root, distDir), { recursive: true, force: true });
    }
  });

  it("a module's TACTIQL error: next build says it byte for byte as a worker's own session says it", { timeout: compileLimit(33) }, async () => {
    const unchecked = addUnchecked();
    const said: string[] = [];
    try {
      for (const shared of ['0', '1']) {
        const trace = join(JOURNAL, `shared-errors-trace-${shared}.jsonl`);
        rmSync(trace, { force: true });
        const output = await build('turbopack', `.next-e2e-shared-errors-${shared}`, { TACTIQL_NEXT_SHARED_COMPILER: shared, TACTIQL_NEXT_LOADER_TRACE: trace }).then(
          (output) => { throw new Error(`the build succeeded:\n${output}`); },
          (error: Error) => error.message,
        );
        said.push(compileErrorsOf(output));
        // What was said by the shared compiler: one checker answered the build.
        if (shared === '1') expect(new Set(traced(trace).filter(isCall).map((call) => call.checker)), 'the checkers of the shared build').toHaveLength(1);
      }
      expect(said[0]).toContain('TACTIQL1352');
      expect(said[1]).toBe(said[0]);
    } finally {
      unchecked.remove();
      for (const shared of ['0', '1']) rmSync(join(root, `.next-e2e-shared-errors-${shared}`), { recursive: true, force: true });
    }
  });
}
