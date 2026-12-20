import { availableParallelism } from 'node:os';

export function testWorkers(env = process.env.TACTIQL_TEST_WORKERS, cores = availableParallelism()): number {
  const limit = Math.max(1, Math.floor(cores / 2));
  if (env && /^\d+%?$/.test(env) && parseInt(env, 10) > 0) {
    const count = env.endsWith('%') ? Math.floor(cores * parseInt(env, 10) / 100) : Number(env);
    return Math.max(1, Math.min(count, limit));
  }
  return Math.min(4, limit);
}

// Timeouts catch hangs. Scaling tests measure CPU time and checker requests separately.
export function compileLimit(quietSeconds: number): number {
  return Math.max(60, Math.ceil(quietSeconds * 10)) * 1000;
}

/**
 * Looks with `look` every `every` ms until `done` holds of what it saw, and returns the last thing
 * it saw. It gives up only once `timeout` ms have passed and it has looked `timeout / every` times:
 * a stall of the whole process (a machine under load stops it for seconds) does not use up the wait
 * while what it waits for has had no turn to run. A wait that never ends still ends, after at least
 * `timeout` ms, later only when the timers run late.
 */
export async function lookUntil<T>(look: () => T | Promise<T>, done: (seen: T) => boolean, { timeout, every }: { timeout: number; every: number }): Promise<T> {
  const started = Date.now();
  for (let looks = 1; ; looks++) {
    const looked = look();
    const seen = looked instanceof Promise ? await looked : looked;
    if (done(seen) || (looks >= timeout / every && Date.now() - started > timeout)) return seen;
    await new Promise((resolve) => setTimeout(resolve, every));
  }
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
  soundnessSites: { cpu: 50, requests: 132_322 },
  scopeSoundness: { cpu: 32, requests: 88_913 },
  scopeWalksSoundness: { cpu: 31, modules: 513 },
  scopeReasonsSoundness: { cpu: 45, modules: 513 },
  namesInCodeSoundness: { cpu: 40, modules: 513 },
  editMatrixCutSoundness: { cpu: 112, modules: 513 },
  readsSoundness: { cpu: 12, requests: 10 },
  textReadsSoundness: { cpu: 36, requests: 88_914 },
  editRequestsSoundness: { cpu: 121, requests: 433_422 },
  editSequenceSeeded: { cpu: 455, modules: 495 },
  oracleGenerated: { cpu: 12, requests: 52_052 },
} as const satisfies Record<string, { cpu: number; requests: number } | { cpu: number; modules: number }>;

const defaultLimit = compileLimit(24);

export const sharedTestOptions = {
  maxWorkers: testWorkers(),
  // Each worker can start its own native checker and bundler.
  env: { GOMAXPROCS: '1', RAYON_NUM_THREADS: '1' },
  testTimeout: defaultLimit,
  hookTimeout: defaultLimit,
};
