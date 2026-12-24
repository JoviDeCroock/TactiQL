/**
 * The operations snapshot the example commits (tactiql.operations.graphql): current according to
 * tactiql check, and left unchanged by `next dev` of the example as a developer has it; and
 * withTactiql's options, which reach a loader task Turbopack cached under others and version
 * webpack's persistent cache, so that a run with the tests' options never writes the snapshot.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { wroteAfterScheduling, type TracedCall } from '@tactiql/next/loader';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../../vitest.shared';
import { GENERATED } from '../generated';
import { writeFixtures } from './fixtures';
import { compiled, edit, env, JOURNAL, journal, root, serve, step, testName, timings, traced, unjournal, until, untilProgress } from './harness';

/** The tests of the describe 'the operations snapshot the example commits'. */
export function operationsSnapshot(): void {
  // Each cold server compiles three routes. Check each bundler on its own
  // so its result does not depend on the time the CLI or the other one took.
  describe('the plain example', () => {
    const file = 'tactiql.operations.graphql';
    let committed: string;
    beforeAll(() => {
      committed = readFileSync(join(root, file), 'utf8');
      journal(file);
      // The example as a developer has it: none of the run's routes.
      for (const path of GENERATED) rmSync(join(root, path), { recursive: true, force: true });
    });
    afterAll(() => {
      unjournal(file);
      writeFixtures();
    });

    it('is current according to tactiql check', () => {
      const check = spawnSync(process.execPath, [join(root, '..', '..', 'packages', 'cli', 'bin', 'tactiql.js'), 'check'], { cwd: root, encoding: 'utf8' });
      expect(check.status, check.stdout + check.stderr).toBe(0);
      expect(check.stdout + check.stderr).not.toMatch(/TACTIQL134\d/);
      expect(readFileSync(join(root, file), 'utf8')).toBe(committed);
    });

    for (const bundler of ['turbopack', 'webpack'] as const) {
      it(`next dev (${bundler}) leaves the committed snapshot unchanged`, async () => {
        const trace = join(JOURNAL, `snapshot-trace-${bundler}.jsonl`);
        rmSync(trace, { force: true });
        const server = await step(`${bundler} next dev ready`, () => serve('dev', bundler, `.next-e2e-plain-${bundler}`, { plain: true, env: { TACTIQL_NEXT_LOADER_TRACE: trace } }));
        try {
          // Each page read to its end: /todos/t1 streams a Suspense boundary, whose modules compile after the status came.
          for (const path of ['/', '/todos/t1']) {
            await step(`${bundler} ${path} answered`, async () => {
              const response = await fetch(server.url + path);
              const html = await response.text();
              expect(response.status, `${bundler} ${path}: ${html.slice(0, 500)}`).toBe(200);
            });
          }
          // A normal run serves GraphQL without the tests' log and controls.
          for (const method of ['GET', 'PATCH', 'DELETE']) {
            const response = await fetch(server.url + '/graphql', { method });
            expect(response.status, method).toBe(405);
            expect(response.headers.get('allow')).toBe('POST');
          }
          // Turbopack writes once a worker's compiles settle (300 ms after its last loader call), which
          // the loader traces: each worker whose calls scheduled a write wrote after the last of them.
          // Webpack writes as it emits, before the page answers.
          if (bundler === 'turbopack') await step(`${bundler} next dev wrote the snapshot`, () => untilProgress(() => wroteAfterScheduling(traced(trace)), server.output, { quiet: 60_000, cap: 180_000 }));
        } finally {
          await server.stop();
        }
        // Nothing compiled after the last write: none was cut short by the stop.
        if (bundler === 'turbopack') expect(wroteAfterScheduling(traced(trace)), 'each worker wrote after its last call that scheduled a write').toBe(true);
        expect(readFileSync(join(root, file), 'utf8'), bundler).toBe(committed);
      });
    }
  });

  it("next dev after withTactiql's options changed, over the same persistent cache (turbopack): the build runs with the new ones", { timeout: compileLimit(21) }, async () => {
    // Turbopack runs cached loader tasks again with the options of the config they were cached
    // under (e2e/upstream/turbopack-stale-loader-options): without the loader's own way to the
    // current options, the second run below kept the snapshot current as the first one did.
    const bundler = 'turbopack';
    const file = 'tactiql.operations.graphql';
    const committed = readFileSync(join(root, file), 'utf8');
    const snapshot = () => readFileSync(join(root, file), 'utf8');
    const distDir = `.next-e2e-options-${bundler}`;
    rmSync(join(root, distDir), { recursive: true, force: true });
    // Each loader call of a run, with the options it carried and those it ran with
    // (TACTIQL_NEXT_LOADER_TRACE in @tactiql/next). It makes a stale call only now and then; the trace
    // shows what every call ran with.
    const traceOf = (run: string) => join(JOURNAL, `loader-trace-${bundler}-${run}.jsonl`);
    const calls = (run: string): TracedCall[] => traced(traceOf(run)).filter((line) => 'file' in line);
    const ranQueries = (run: string) => calls(run).some((call) => call.file === join(root, QUERIES));
    const runs = async (run: string, options: { plain?: boolean }) => {
      rmSync(traceOf(run), { force: true });
      const server = await step(`${run} next dev ready`, () => serve('dev', bundler, distDir, { ...options, keepCache: true, env: { TACTIQL_NEXT_LOADER_TRACE: traceOf(run) } }));
      try {
        // `/` imports src/queries.ts (its definitions), the module the second run finds changed.
        await step(`${run} next dev compiled /`, () => compiled(server, '/'));
        await step(`${run} next dev ran the loader on ${QUERIES}`, () => untilProgress(() => ranQueries(run), server.output, { quiet: 60_000, cap: 180_000 }));
        if (options.plain) await step(`${run} next dev wrote the snapshot`, () => untilProgress(() => snapshot() !== committed, server.output, { quiet: 60_000, cap: 180_000 }));
      } finally {
        await server.stop();
      }
      return calls(run);
    };
    journal(file);
    try {
      // The example's config as a developer has it: next dev keeps the snapshot current (with the
      // fixtures' operations, so it changes).
      const first = await runs('first', { plain: true });
      expect(first.length).toBeGreaterThan(0);
      expect(first.every((call) => call.used && call.current)).toBe(true);
      writeFileSync(join(root, file), committed);
      // Then snapshot: false (the tests' config), and a module every route imports changed.
      const queries = readFileSync(join(root, QUERIES), 'utf8');
      const change = edit(QUERIES, queries, `${queries}\n// Changed between two runs of next dev.\n`);
      let second: TracedCall[];
      try {
        second = await runs('second', {});
      } finally {
        change.restore();
      }
      timings.push(`${testName()}second next dev: ${second.length} loader calls, ${second.filter((call) => call.given).length} with the first run's options`);
      // Every call ran with the current options, whichever it carried: none could write the snapshot.
      expect(second.filter((call) => call.used || !call.current)).toEqual([]);
      expect(readFileSync(join(root, file), 'utf8')).toBe(committed);
    } finally {
      unjournal(file);
    }
  });

  it("webpack's next dev keeps the snapshot current, and versions its persistent cache by withTactiql's options: a run with other options starts without it", { timeout: compileLimit(32) }, async () => {
    // Webpack runs @tactiql/unplugin's plugin in the process, made from the current config; what a
    // run could take from one of other options is only webpack's persistent cache, which webpack
    // drops whole when its version differs. So one run, and the version its cache was stored under.
    const bundler = 'webpack';
    const file = 'tactiql.operations.graphql';
    const committed = readFileSync(join(root, file), 'utf8');
    const distDir = `.next-e2e-options-${bundler}`;
    rmSync(join(root, distDir), { recursive: true, force: true });
    journal(file);
    try {
      const server = await step('next dev ready', () => serve('dev', bundler, distDir, { plain: true, keepCache: true }));
      try {
        await step('next dev compiled /', () => compiled(server, '/'));
        await step('next dev wrote the snapshot', () => untilProgress(() => readFileSync(join(root, file), 'utf8') !== committed, server.output, { quiet: 60_000, cap: 180_000 }));
        // Webpack stores a new cache once its compilers are idle for 5 s (idleTimeoutForInitialStore).
        await step('webpack stored its cache', () => until(() => WEBPACK_COMPILERS.every((name) => cacheVersionOf(distDir, name) !== undefined), 60_000, () => `the caches of ${distDir}: ${WEBPACK_COMPILERS.map((name) => `${name} ${cacheVersionOf(distDir, name)}`).join(', ')}`));
      } finally {
        await server.stop();
      }
      // The stamp of the config the run had (a developer's: the snapshot kept current), which one of
      // the tests' options (snapshot: false) does not share.
      const stamp = stampOf(env(distDir, { plain: true }));
      expect(WEBPACK_COMPILERS.map((name) => cacheVersionOf(distDir, name))).toEqual(WEBPACK_COMPILERS.map(() => stamp));
      expect(stampOf(env(distDir))).not.toBe(stamp);
    } finally {
      unjournal(file);
      rmSync(join(root, distDir), { recursive: true, force: true });
    }
  });
}

/** The compilers of webpack's next dev, each with a persistent cache of its own. */
const WEBPACK_COMPILERS = ['client-development', 'server-development'];

/** The withTactiql stamp in the version of a webpack compiler's persistent cache, once it was stored. */
function cacheVersionOf(distDir: string, compiler: string): string | undefined {
  try {
    return /\|tactiql:([0-9a-f]{16})/.exec(gunzipSync(readFileSync(join(root, distDir, 'dev', 'cache', 'webpack', compiler, 'index.pack.gz'))).toString('latin1'))?.[1];
  } catch {
    // Not stored yet, or being written.
    return undefined;
  }
}

/** The stamp withTactiql gives the example's next.config.ts in an environment (TACTIQL_E2E turns the snapshot off). */
function stampOf(environment: NodeJS.ProcessEnv): string {
  const script = `const { default: config } = await import(${JSON.stringify(pathToFileURL(join(root, 'next.config.ts')).href)});
console.log(Object.values(config.turbopack.rules).flatMap((rule) => rule.loaders ?? []).find((loader) => loader.options?.stamp).options.stamp);`;
  return execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, env: environment, encoding: 'utf8' }).trim();
}

/** A module every route imports (through the definitions it holds). */
const QUERIES = 'src/queries.ts';
