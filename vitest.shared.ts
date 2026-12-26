import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

export function testWorkers(env = process.env.TACTIQL_TEST_WORKERS, cores = availableParallelism()): number {
  const limit = Math.max(1, Math.floor(cores / 2));
  if (env && /^\d+%?$/.test(env) && parseInt(env, 10) > 0) {
    const count = env.endsWith('%') ? Math.floor((cores * parseInt(env, 10)) / 100) : Number(env);
    return Math.max(1, Math.min(count, limit));
  }
  return Math.min(4, limit);
}

/**
 * Some test projects include deliberately invalid code. Read their diagnostics in the same
 * file(line,column) format on every terminal. A crash or a failed invocation must fail the
 * test even when the caller only checks errors from one source file.
 */
export function tscDiagnostics(
  cwd: string,
  args: string[],
  tsc = join(import.meta.dirname, 'node_modules/typescript/bin/tsc'),
): string {
  const { status, signal, error, stdout, stderr } = spawnSync(process.execPath, [tsc, ...args, '--pretty', 'false'], {
    cwd,
    encoding: 'utf8',
  });
  if (error) throw error;
  if (status === 0) return stdout;
  const reported = (status === 1 || status === 2) && /\(\d+,\d+\): error TS\d+:/.test(stdout);
  if (reported && !/^error TS\d+:/m.test(stdout)) return stdout;
  throw new Error(`tsc in ${cwd} failed (${signal ?? status})\n${stdout}${stderr}`);
}

/** Runs the example in `root` with its own Vitest and config, as its `pnpm test` does, and returns what that printed. */
export function runOwnTests(root: string): { status: number | null; output: string } {
  const vitest = join(dirname(createRequire(join(root, 'package.json')).resolve('vitest/package.json')), 'vitest.mjs');
  const { status, stdout, stderr } = spawnSync(process.execPath, [vitest, 'run'], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'test',
      VITEST: undefined,
      VITEST_POOL_ID: undefined,
      VITEST_WORKER_ID: undefined,
    },
  });
  return { status, output: stripVTControlCharacters(`${stdout}\n${stderr}`) };
}

// Timeouts catch hangs. Scaling tests measure CPU time and checker requests separately. `times`: a test that does the
// measured work more than once over (oracleGenerated.test.ts given more seeds than the 400 measured) gets that many.
export function compileLimit(quietSeconds: number, times = 1): number {
  return Math.max(60, Math.ceil(quietSeconds * times * 10)) * 1000;
}

/**
 * Looks with `look` every `every` ms until `done` holds of what it saw, and returns the last thing
 * it saw. It gives up only once `timeout` ms have passed and it has looked `timeout / every` times:
 * a stall of the whole process (a machine under load stops it for seconds) does not use up the wait
 * while what it waits for has had no turn to run. A wait that never ends still ends, after at least
 * `timeout` ms, later only when the timers run late.
 */
export async function lookUntil<T>(
  look: () => T | Promise<T>,
  done: (seen: T) => boolean,
  { timeout, every }: { timeout: number; every: number },
): Promise<T> {
  const started = Date.now();
  for (let looks = 1; ; looks++) {
    const looked = look();
    const seen = looked instanceof Promise ? await looked : looked;
    if (done(seen) || (looks >= timeout / every && Date.now() - started > timeout)) return seen;
    await new Promise((resolve) => setTimeout(resolve, every));
  }
}

/**
 * Waits until `check` passes (returns without throwing, as an `expect` that holds), by `lookUntil`'s
 * rule: a look every `every` ms, given up only after `timeout` ms and `timeout / every` looks; then
 * it throws what the last look threw. `turn`, when given, runs before each look: a React test passes
 * one that awaits `act()` over a short timer, so that what React queued under `act` is rendered
 * before it looks. For "until it shows"; "nothing more happens" is a wait of its own.
 */
export async function untilPasses(
  check: () => void,
  { timeout = 2_000, every = 2, turn }: { timeout?: number; every?: number; turn?: () => unknown } = {},
): Promise<void> {
  const failed = await lookUntil(
    async () => {
      if (turn) await turn();
      try {
        check();
        return undefined;
      } catch (error) {
        return { error };
      }
    },
    (seen) => !seen,
    { timeout, every },
  );
  if (failed) throw failed.error;
}

/**
 * For a check that must come true and then stay true ("shows Bob, and nothing more was asked"): looks until `check`
 * passes, by `untilPasses`'s rule, then waits `quiet()` and runs `check` once more. The first part waits for what has
 * to come, however long a loaded machine takes; the quiet is the time something that must not come has to show up.
 * A stall can only make the quiet pass more easily, never fail a right answer.
 */
export async function untilSteady(
  check: () => void,
  { quiet, ...look }: { quiet: () => unknown; timeout?: number; every?: number; turn?: () => unknown },
): Promise<void> {
  await untilPasses(check, look);
  await quiet();
  check();
}

/**
 * What each test that compiles the soundness project measured alone, on the first whole check of a fresh compiler (never
 * a warm one, which asks the checker less):
 * - `cpu`: its CPU seconds (user + sys from `time`, the larger of the two backends). Its limit is ten times that,
 *   `compileLimit(MEASURES.<key>.cpu)`, which test-limits.test.ts requires of a test that names the soundness project.
 * - `requests`: the checker requests its compile made (`countRequests`), the same on every machine and under any load.
 *   `withinMeasure` fails the test when it makes more than 1.5 times as many.
 * - `modules`, for a test that cannot count its requests: the soundness project's modules, which test-limits.test.ts
 *   holds to at most 1.25 times.
 * A count may go down. When one goes up for a reason, measure the test alone and record both numbers again.
 */
export const MEASURES = {
  soundnessSites: { cpu: 50, requests: 142_851 },
  scopeSoundness: { cpu: 32, requests: 101_246 },
  scopeWalksSoundness: { cpu: 31, modules: 534 },
  scopeReasonsSoundness: { cpu: 45, modules: 534 },
  namesInCodeSoundness: { cpu: 40, modules: 534 },
  editMatrixCutSoundness: { cpu: 112, modules: 534 },
  readsSoundness: { cpu: 12, requests: 10 },
  textReadsSoundness: { cpu: 36, requests: 101_247 },
  editRequestsSoundness: { cpu: 73, requests: 340_397 },
  editSequenceSeeded: { cpu: 455, modules: 495 },
  oracleGenerated: { cpu: 12, requests: 49_062 },
} as const satisfies Record<string, { cpu: number; requests: number } | { cpu: number; modules: number }>;

const defaultLimit = compileLimit(24);

export const sharedTestOptions = {
  maxWorkers: testWorkers(),
  // Each worker can start its own native checker and bundler.
  env: { GOMAXPROCS: '1', RAYON_NUM_THREADS: '1' },
  testTimeout: defaultLimit,
  hookTimeout: defaultLimit,
};
