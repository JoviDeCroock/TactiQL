/**
 * The operations snapshot with Next.js, by the rule of the other plugins: a dev server keeps
 * it current, a one-off build writes none. Webpack's `next dev` is a watch build (see
 * `@tactiql/unplugin`'s test); Turbopack's runs the loader in development mode. And
 * `withTactiql(config, { snapshot: false })` leaves the file alone in development too.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import { BuildSession } from '@tactiql/compiler';
import { closeSessions } from '../src/session-host.ts';
import { compile, config, project, settle, snapshot } from './loader-project.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-next-snapshot-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('the operations snapshot with Next.js', { timeout: compileLimit(4) }, () => {
  it("next build (Turbopack's loader in production) writes none", async () => {
    const root = project(scratch, 'build');
    await compile({ root, config }, 'production');
    await settle();
    expect(snapshot(root)).toBeUndefined();
  });

  it('next dev (Turbopack) keeps it current once its compiles settle', async () => {
    const root = project(scratch, 'dev');
    await compile({ root, config });
    await lookUntil(
      () => snapshot(root),
      (written) => written !== undefined,
      { timeout: 30_000, every: 100 },
    );
    expect(snapshot(root)).toContain('# queries_viewerQuery · query');
  });

  it('next dev (Turbopack) stopped right after a compile still writes the snapshot that compile scheduled', async () => {
    const root = project(scratch, 'stopped');
    await compile({ root, config });
    // The process ends within the write's delay: the shared compiler's end (SIGTERM, SIGINT, SIGHUP, its owner gone)
    // and a worker's exit close the sessions so.
    await closeSessions();
    expect(snapshot(root)).toContain('# queries_viewerQuery · query');
  });

  it('withTactiql(config, { snapshot: false }): next dev leaves it alone, with Turbopack and with webpack', async () => {
    const root = project(scratch, 'off');
    await compile({ root, config, snapshot: false });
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
