/**
 * How a process that compiles for Turbopack closes its sessions: the shared compiler process as it
 * ends (its build killed or done), a worker as it exits, a session made again with new options.
 * Nothing reads a session's operations after that, so closing one must not ask the checker for
 * every operation of the project first: in the shared compiler process of a killed build of the
 * example app, that took 7 to 14 s under load, and the process, its checker and its socket stayed
 * for as long. Counted here by the calls that build the manifest, on a project that persists its
 * operations (the only kind a closing session built it for).
 */
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BuildSession } from '@tactiql/compiler';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import tactiqlLoader, { type LoaderOptions } from '../src/loader.ts';
import { closeSessions, sessionCount } from '../src/session-host.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';

// Sessions in this process, where the test sees them, as the shared compiler process holds them.
process.env.TACTIQL_NEXT_SHARED_COMPILER = '0';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-session-close-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function load(options: LoaderOptions, file: string): Promise<{ code?: string; error?: string }> {
  return new Promise((resolve) => {
    tactiqlLoader.call(
      {
        resourcePath: file,
        mode: 'production',
        getOptions: () => options,
        async: () => (error, code) => resolve(error ? { error: error.message } : { code: code! }),
        addDependency: () => {},
        addContextDependency: () => {},
        emitWarning: () => {},
      },
      readFileSync(file, 'utf8'),
    );
  });
}

describe('closing the sessions of a process that compiles for Turbopack', () => {
  it(
    "asks for no manifest of the project's operations: nothing reads it once the process ends",
    async () => {
      const root = join(scratch, 'project');
      cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
      linkRuntime(root);
      const options: LoaderOptions = { root, config: { schema: 'schema.graphql', persisted: true } };
      const compiled = await load(options, join(root, 'src', 'queries.ts'));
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
