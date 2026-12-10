/**
 * What every test config of the repository shares: the root's (`pnpm test`) and a
 * package's run from its own directory (`packages/compiler`), so a test gets the same limits
 * wherever it is started.
 *
 * Several full runs often share this machine (agents, a person): a run takes about half the
 * cores by default, so two or three runs side by side each finish, and each test's limit
 * is a hang detector, many times the test's quiet time, not a speed check.
 */
import { availableParallelism } from 'node:os';

/**
 * How many test files run at once: `NOGQL_TEST_WORKERS` (a count, or a share of the cores
 * such as `100%` for a machine of one's own), else half the cores.
 */
export function testWorkers(env: string | undefined = process.env.NOGQL_TEST_WORKERS): number | string {
  if (env && /^\d+%$/.test(env)) return env;
  if (env && /^\d+$/.test(env) && Number(env) > 0) return Number(env);
  return Math.max(1, Math.floor(availableParallelism() / 2));
}

/**
 * How much slower than on a quiet machine a test may run and still count as working: with
 * three full runs side by side (load 40 to 60 on ten cores) compiling tests ran up to six
 * times slower than alone.
 */
export const SLOWDOWN = 10;

/**
 * The limit of a test whose work is compiling (a compiler over a project, the CLI, a
 * bundler): `SLOWDOWN` times what it takes alone on a quiet machine, at least a minute. A test
 * whose time is part of what it checks measures counts or its own CPU time instead (see
 * `scaling.test.ts`): no limit tells load from slowness.
 */
export function compileLimit(quietSeconds: number): number {
  return Math.max(60, Math.ceil(quietSeconds * SLOWDOWN)) * 1000;
}

/** The limit of a test, or a hook, that no other names: compiling a small project, or none. */
export const DEFAULT_LIMIT = compileLimit(24);

export const sharedTestOptions = {
  maxWorkers: testWorkers(),
  testTimeout: DEFAULT_LIMIT,
  hookTimeout: DEFAULT_LIMIT,
};
