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
  soundnessSites: { cpu: 50, requests: 121_318 },
  scopeSoundness: { cpu: 32, requests: 79_427 },
  scopeWalksSoundness: { cpu: 31, modules: 511 },
  scopeReasonsSoundness: { cpu: 45, modules: 511 },
  namesInCodeSoundness: { cpu: 40, modules: 511 },
  editMatrixCutSoundness: { cpu: 112, modules: 511 },
  readsSoundness: { cpu: 12, requests: 10 },
  textReadsSoundness: { cpu: 36, requests: 79_428 },
  editRequestsSoundness: { cpu: 121, requests: 386_164 },
  editSequenceSeeded: { cpu: 455, modules: 495 },
} as const satisfies Record<string, { cpu: number; requests: number } | { cpu: number; modules: number }>;

const defaultLimit = compileLimit(24);

export const sharedTestOptions = {
  maxWorkers: testWorkers(),
  // Each worker can start its own native checker and bundler.
  env: { GOMAXPROCS: '1', RAYON_NUM_THREADS: '1' },
  testTimeout: defaultLimit,
  hookTimeout: defaultLimit,
};
