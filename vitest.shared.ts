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

const defaultLimit = compileLimit(24);

export const sharedTestOptions = {
  maxWorkers: testWorkers(),
  // Each worker can start its own native checker and bundler.
  env: { GOMAXPROCS: '1', RAYON_NUM_THREADS: '1' },
  testTimeout: defaultLimit,
  hookTimeout: defaultLimit,
};
