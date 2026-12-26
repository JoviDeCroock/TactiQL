/**
 * The options Turbopack's loader runs with. Turbopack's persistent dev cache runs cached loader
 * tasks again with the options of the config they were cached under, after that config changed
 * (examples/next/e2e/upstream/turbopack-stale-loader-options): a worker is called with two
 * option sets. The loader runs with withTactiql's current options whatever a call carries, and a
 * worker holds one session per project.
 */
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import { BuildSession } from '@tactiql/compiler';
import { withTactiql } from '../src/index.ts';
import tactiqlLoader, {
  isCall,
  optionsVariable,
  sessionCount,
  wroteAfterScheduling,
  type LoaderOptions,
  type Traced,
} from '../src/loader.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';

// Sessions in this process, where the test sees them: the shared compiler process has its own test (shared-compiler.test.ts).
process.env.TACTIQL_NEXT_SHARED_COMPILER = '0';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-next-loader-options-')));
const SNAPSHOT = 'tactiql.operations.graphql';
const config = { schema: 'schema.graphql', snapshot: true };
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
afterAll(() => {
  for (const root of roots) delete process.env[optionsVariable(root)];
  rmSync(scratch, { recursive: true, force: true });
});

function project(name: string): string {
  const root = join(scratch, name);
  cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
  linkRuntime(root);
  roots.push(root);
  return root;
}

const snapshot = (root: string) =>
  existsSync(join(root, SNAPSHOT)) ? readFileSync(join(root, SNAPSHOT), 'utf8') : undefined;
// For a snapshot that must not be written: the session writes 300 ms after its last compile (scheduleSnapshot's
// delay), so 800 ms covers the timer and the write on a quiet machine; a stall only delays a write, so it can make
// such a check pass, never fail a right answer. A write that must come is looked for with lookUntil instead.
const settle = () => new Promise((resolve) => setTimeout(resolve, 800));

/** The loader of a `next dev` worker, called for every module of the project with `options` (or for `files`). */
async function compile(
  root: string,
  options: LoaderOptions,
  files = readdirSync(join(root, 'src'))
    .filter((name) => name.endsWith('.ts') && !name.includes('.spec.'))
    .map((name) => join(root, 'src', name)),
): Promise<void> {
  for (const resourcePath of files) {
    await new Promise<void>((resolve, reject) => {
      tactiqlLoader.call(
        {
          resourcePath,
          mode: 'development',
          getOptions: () => options,
          async: () => (error: Error | null) => (error ? reject(error) : resolve()),
          addDependency: () => {},
          addContextDependency: () => {},
          emitWarning: () => {},
        },
        readFileSync(resourcePath, 'utf8'),
      );
    });
  }
}

/** The options withTactiql gives Turbopack's rule (and puts where the loader finds them). */
function ruleOptions(root: string, options: { snapshot?: boolean }): LoaderOptions {
  const rules = withTactiql({}, { root, config, ...options }).turbopack!.rules as Record<
    string,
    { loaders: { options: LoaderOptions }[] }
  >;
  return Object.values(rules)[0]!.loaders[0]!.options;
}

describe("Turbopack's loader, called with options of an earlier config", { timeout: compileLimit(2) }, () => {
  it("runs with withTactiql's current options and one session, whichever options a call carries", async () => {
    const root = project('current');
    const traced = join(scratch, 'current-trace.jsonl');
    vi.stubEnv('TACTIQL_NEXT_LOADER_TRACE', traced);
    const start = vi.spyOn(BuildSession.prototype, 'start');
    // The config now says snapshot: false; a task cached under the config before it (which
    // said nothing of the snapshot) runs first, then the current ones.
    const current = ruleOptions(root, { snapshot: false });
    expect(current.stamp).toMatch(/^[0-9a-f]{16}$/);
    const stale: LoaderOptions = { root, config };
    await compile(root, stale);
    await compile(root, current);
    await compile(root, stale);
    await settle();
    expect(start).toHaveBeenCalledTimes(1);
    expect(sessionCount(root)).toBe(1);
    expect(snapshot(root)).toBeUndefined();
    // TACTIQL_NEXT_LOADER_TRACE: each call, the options it carried and those it ran with.
    const calls = readFileSync(traced, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Traced)
      .filter(isCall);
    // The stale calls carried snapshot: true (the default); every call ran with snapshot: false.
    expect(new Set(calls.map(({ given, used, current }) => JSON.stringify([given, used, current])))).toEqual(
      new Set(['[true,false,true]', '[false,false,true]']),
    );
    expect(calls.filter((call) => call.given).length).toBeGreaterThan(calls.filter((call) => !call.given).length);
  });

  it('makes its session again when the config changes, with the new options', async () => {
    const root = project('changed');
    const start = vi.spyOn(BuildSession.prototype, 'start');
    await compile(root, ruleOptions(root, { snapshot: false }));
    await settle();
    expect(snapshot(root)).toBeUndefined();
    const exits = process.listenerCount('exit');
    // next dev again after the config changed (here, in the same process): the cached tasks
    // still carry the old options.
    const before = ruleOptions(root, { snapshot: false });
    const after = ruleOptions(root, { snapshot: true });
    expect(after.stamp).not.toBe(before.stamp);
    await compile(root, before);
    expect(start).toHaveBeenCalledTimes(2);
    expect(sessionCount(root)).toBe(1);
    await lookUntil(
      () => snapshot(root),
      (written) => written !== undefined,
      { timeout: 30_000, every: 100 },
    );
    expect(snapshot(root)).toContain('# queries_viewerQuery · query');
    // The replaced session is closed and nothing of the process holds it: its listener for the process's end is gone.
    expect(process.listenerCount('exit')).toBe(exits);
  });

  it('without withTactiql, keeps the session of the first options it was called with', async () => {
    const root = project('alone');
    const start = vi.spyOn(BuildSession.prototype, 'start');
    await compile(root, { root, config, snapshot: false });
    await compile(root, { root, config });
    await settle();
    expect(start).toHaveBeenCalledTimes(1);
    expect(sessionCount(root)).toBe(1);
    expect(snapshot(root)).toBeUndefined();
  });
});

describe("the loader's trace of next dev's snapshot writes", { timeout: compileLimit(2) }, () => {
  const lines = (file: string) =>
    readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Traced);

  it('says of each call whether it scheduled a write: a module of the project does, a file the project does not compile does not', async () => {
    const root = project('scheduled');
    const traced = join(scratch, 'scheduled-trace.jsonl');
    vi.stubEnv('TACTIQL_NEXT_LOADER_TRACE', traced);
    const outside = join(scratch, 'outside.js');
    writeFileSync(outside, 'export const outside = 1;\n');
    const options = ruleOptions(root, { snapshot: true });
    await compile(root, options);
    // Last: a call that compiles nothing, as Turbopack hands a worker the generated module or TactiQL's own dist.
    await compile(root, options, [outside]);
    const calls = lines(traced).filter(isCall);
    expect(calls.filter((call) => call.file === outside).map((call) => call.scheduled)).toEqual([false]);
    expect(calls.filter((call) => call.file !== outside).every((call) => call.scheduled)).toBe(true);
    await lookUntil(
      () => wroteAfterScheduling(lines(traced)),
      (wrote) => wrote,
      { timeout: 30_000, every: 100 },
    );
    expect(wroteAfterScheduling(lines(traced))).toBe(true);
  });

  it('waits only for workers whose calls scheduled a write: one whose only call compiled nothing has none to wait for', () => {
    const call = (pid: number, file: string, scheduled: boolean): Traced => ({
      pid,
      file,
      given: true,
      used: true,
      current: true,
      scheduled,
    });
    // A failed run's trace, in short: two workers wrote after their last compile; one was handed only the generated module.
    const kept: Traced[] = [
      call(1, '/app/src/app/page.tsx', true),
      call(2, '/app/src/queries.ts', true),
      { pid: 1, snapshot: false },
      { pid: 2, snapshot: true },
      call(3, '/app/src/graphql.ts', false),
    ];
    expect(wroteAfterScheduling(kept)).toBe(true);
    // A worker that compiled after its last write has one still to come.
    expect(wroteAfterScheduling([...kept, call(2, '/app/src/app/layout.tsx', true)])).toBe(false);
    // Nothing scheduled yet: nothing written either.
    expect(wroteAfterScheduling([call(3, '/app/src/graphql.ts', false)])).toBe(false);
    expect(wroteAfterScheduling([])).toBe(false);
  });
});

describe("withTactiql's stamp, which the bundlers' persistent caches are keyed by", () => {
  /** What withTactiql makes of Next.js's webpack config: its cache's version. */
  function webpackVersion(root: string, options: { verify?: boolean } = {}): string {
    const config = { cache: { type: 'filesystem', version: 'next' } as { version?: string } };
    withTactiql({}, { root, ...options }).webpack!(config as never, { dev: true, isServer: false });
    return config.cache.version!;
  }

  it("changes with withTactiql's options and with the project's config file, which no module names as a dependency", () => {
    const root = project('stamp');
    const stampOf = (options: { verify?: boolean } = {}) => {
      const rules = withTactiql({}, { root, ...options }).turbopack!.rules as Record<
        string,
        { loaders: { options: LoaderOptions }[] }
      >;
      return Object.values(rules)[0]!.loaders[0]!.options.stamp;
    };
    const first = stampOf();
    expect(stampOf()).toBe(first);
    expect(stampOf({ verify: false })).not.toBe(first);
    // Webpack's cache: Next.js's version of it, and the stamp.
    expect(webpackVersion(root)).toBe(`next|tactiql:${first}`);
    appendFileSync(join(root, 'tactiql.config.ts'), '// Edited.\n');
    expect(stampOf()).not.toBe(first);
    expect(webpackVersion(root)).not.toBe(`next|tactiql:${first}`);
  });
});
