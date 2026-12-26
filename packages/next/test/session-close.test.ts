/**
 * How a process that compiles for Turbopack closes its sessions: the shared compiler process as it
 * ends (its build killed or done), a worker as it exits, a session made again with new options.
 * Nothing reads a session's operations after that, so closing one must not ask the checker for
 * every operation of the project first: in the shared compiler process of a killed build of the
 * example app, that took 7 to 14 s under load, and the process, its checker and its socket stayed
 * for as long. Counted here by the calls that build the manifest, on a project that persists its
 * operations (the only kind a closing session built it for).
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BuildSession } from '@tactiql/compiler';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { LoaderOptions } from '../src/loader.ts';
import { closeSessions, sessionCount } from '../src/session-host.ts';
import { load, project } from './loader-project.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-session-close-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('closing the sessions of a process that compiles for Turbopack', () => {
  it(
    "asks for no manifest of the project's operations: nothing reads it once the process ends",
    async () => {
      const root = project(scratch, 'project');
      const options: LoaderOptions = { root, config: { schema: 'schema.graphql', persisted: true } };
      const compiled = await load(options, join(root, 'src', 'queries.ts'), 'production');
      expect(compiled.error).toBeUndefined();
      expect(sessionCount(root)).toBe(1);
      const manifests = vi.spyOn(BuildSession.prototype, 'manifest');
      try {
        await closeSessions();
        expect(sessionCount(root)).toBe(0);
        expect(manifests).not.toHaveBeenCalled();
      } finally {
        manifests.mockRestore();
      }
    },
    compileLimit(1),
  );
});
