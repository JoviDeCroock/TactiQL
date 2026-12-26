/**
 * The operations snapshot with Next.js, by the rule of the other plugins: a dev server keeps
 * it current, a one-off build writes none. Webpack's `next dev` is a watch build (see
 * `@tactiql/unplugin`'s test); Turbopack's runs the loader below in development mode. And
 * `withTactiql(config, { snapshot: false })` leaves the file alone in development too.
 */
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import { BuildSession } from '@tactiql/compiler';
import tactiqlLoader, { type LoaderOptions } from '../src/loader.ts';
import { closeSessions } from '../src/session-host.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';

// Sessions in this process, where the test sees them: the shared compiler process has its own test (shared-compiler.test.ts).
process.env.TACTIQL_NEXT_SHARED_COMPILER = '0';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-next-snapshot-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const SNAPSHOT = 'tactiql.operations.graphql';
const config = { schema: 'schema.graphql', snapshot: true };

function project(name: string): string {
  const root = join(scratch, name);
  cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
  linkRuntime(root);
  return root;
}

const snapshot = (root: string) =>
  existsSync(join(root, SNAPSHOT)) ? readFileSync(join(root, SNAPSHOT), 'utf8') : undefined;

/** Turbopack compiles every module of the project with the loader, in `mode`. */
async function turbopack(
  root: string,
  mode: 'development' | 'production',
  options: Partial<LoaderOptions> = {},
): Promise<void> {
  const loaderOptions: LoaderOptions = { root, config, ...options };
  for (const file of readdirSync(join(root, 'src')).filter(
    (name) => name.endsWith('.ts') && !name.includes('.spec.'),
  )) {
    const resourcePath = join(root, 'src', file);
    await new Promise<void>((resolve, reject) => {
      tactiqlLoader.call(
        {
          resourcePath,
          mode,
          getOptions: () => loaderOptions,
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

// For a snapshot that must not be written: the session writes 300 ms after its last compile (scheduleSnapshot's
// delay), so 800 ms covers the timer and the write on a quiet machine; a stall only delays a write, so it can make
// such a check pass, never fail a right answer. A write that must come is looked for with lookUntil instead.
const settle = () => new Promise((resolve) => setTimeout(resolve, 800));

describe('the operations snapshot with Next.js', { timeout: compileLimit(4) }, () => {
  it("next build (Turbopack's loader in production) writes none", async () => {
    const root = project('build');
    await turbopack(root, 'production');
    await settle();
    expect(snapshot(root)).toBeUndefined();
  });

  it('next dev (Turbopack) keeps it current once its compiles settle', async () => {
    const root = project('dev');
    await turbopack(root, 'development');
    await lookUntil(
      () => snapshot(root),
      (written) => written !== undefined,
      { timeout: 30_000, every: 100 },
    );
    expect(snapshot(root)).toContain('# queries_viewerQuery · query');
  });

  it('next dev (Turbopack) stopped right after a compile still writes the snapshot that compile scheduled', async () => {
    const root = project('stopped');
    await turbopack(root, 'development');
    // The process ends within the write's delay: the shared compiler's end (SIGTERM, SIGINT, SIGHUP, its owner gone)
    // and a worker's exit close the sessions so.
    await closeSessions();
    expect(snapshot(root)).toContain('# queries_viewerQuery · query');
  });

  it('withTactiql(config, { snapshot: false }): next dev leaves it alone, with Turbopack and with webpack', async () => {
    const root = project('off');
    await turbopack(root, 'development', { snapshot: false });
    await settle();
    expect(snapshot(root)).toBeUndefined();
    // Webpack's compilers share one session made with withTactiql's options.
    const session = new BuildSession({ config, snapshot: false });
    await session.start(root, { serve: true, production: false });
    try {
      expect(session.writeSnapshot()).toBe(false);
      session.scheduleSnapshot(0);
      await settle();
      expect(snapshot(root)).toBeUndefined();
    } finally {
      session.close();
    }
  });
});
