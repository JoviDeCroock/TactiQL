/**
 * The operations snapshot in development: the dev server writes it when it starts and after
 * a module changes, once changes settle, and never writes a file that would be the same (a
 * write it makes is not a change that starts another: no watcher loop). A build writes none.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BuildSession } from '@tactiql/compiler';
import { build, createServer, type ViteDevServer } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import tactiql from '../src/index.ts';
import { viteWatch } from './watching.ts';

const here = dirname(fileURLToPath(import.meta.url));
// Inside the package, so the project resolves the runtime.
const scratch = join(here, '.scratch', `snapshot-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const SNAPSHOT = 'tactiql.operations.graphql';

/** The Vitest fixture, with the snapshot asked for in its config. */
function project(name: string): string {
  const root = join(scratch, name);
  mkdirSync(scratch, { recursive: true });
  cpSync(join(here, 'vitest-fixture'), root, { recursive: true });
  const config = join(root, 'tactiql.config.ts');
  writeFileSync(config, readFileSync(config, 'utf8').replace("runtime: '@tactiql/runtime',", "runtime: '@tactiql/runtime',\n  snapshot: true,"));
  return root;
}

function edit(root: string, file: string, from: string, to: string): void {
  const path = join(root, 'src', file);
  const text = readFileSync(path, 'utf8');
  expect(text).toContain(from);
  writeFileSync(path, text.replace(from, to));
}

/** Waits for the snapshot file to hold a text (written after changes settle). */
async function until(root: string, includes: string): Promise<string> {
  const file = join(root, SNAPSHOT);
  for (const started = Date.now(); ;) {
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    if (text.includes(includes) || Date.now() - started > 60_000) return text;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function serve(root: string): Promise<ViteDevServer> {
  return createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    plugins: [tactiql()],
    server: { middlewareMode: true, ws: false, watch: viteWatch },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
}

describe('the operations snapshot in development', { timeout: compileLimit(1) }, () => {
  it('the dev server writes it at start and after a reader changes', async () => {
    const root = project('dev');
    const server = await serve(root);
    try {
      // Started: written once the compiler is up (a server compiles on its first request, or its warmup).
      await server.transformRequest('/src/queries.ts');
      const first = await until(root, '# queries_viewerQuery');
      expect(first).toContain('# queries_viewerQuery · query · src/queries.ts');
      expect(first).not.toContain('email');
      edit(root, 'contact.ts', 'return user?.name;', 'return user?.email;');
      // What the server's watcher reports, now rather than when the file system gets to it.
      server.watcher.emit('change', join(root, 'src', 'contact.ts'));
      const second = await until(root, 'email');
      expect(second).toContain('    #@ read at src/contact.ts › viewerContact\n    email\n');
    } finally {
      await server.close();
    }
  });

  it('writes nothing when nothing changes: its own write is no change, and a module saved as it was is none', async () => {
    const root = project('session');
    const session = new BuildSession();
    await session.start(root, { serve: true, production: false });
    try {
      expect(session.writeSnapshot()).toBe(true);
      const file = join(root, SNAPSHOT);
      const written = statSync(file).mtimeMs;
      // The write, as a watcher reports it: no module's output depends on it, and the snapshot is the same.
      expect(session.changed([{ file, event: 'update' }])).toEqual([]);
      expect(session.writeSnapshot()).toBe(false);
      // A module saved without a change: the same snapshot, not written.
      const contact = join(root, 'src', 'contact.ts');
      writeFileSync(contact, readFileSync(contact, 'utf8'));
      session.changed([{ file: contact, event: 'update' }]);
      expect(session.writeSnapshot()).toBe(false);
      expect(statSync(file).mtimeMs).toBe(written);
      // A module with an error: the snapshot stays as it is until it compiles.
      edit(root, 'contact.ts', 'return user?.name;', 'return (user as any).name;');
      session.changed([{ file: contact, event: 'update' }]);
      expect(session.writeSnapshot()).toBe(false);
    } finally {
      session.close();
    }
  });

  it('a build writes none', async () => {
    const root = project('build');
    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [tactiql()],
      build: { write: false, lib: { entry: join(root, 'src', 'queries.ts'), formats: ['es'] }, rollupOptions: { external: [/^@tactiql\//, /^@urql\//] } },
    });
    expect(existsSync(join(root, SNAPSHOT))).toBe(false);
  });
});
