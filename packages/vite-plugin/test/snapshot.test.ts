/**
 * The operations snapshot in development: the dev server writes it when it starts and after
 * a module changes, once changes settle, and never writes a file that would be the same (a
 * write it makes is not a change that starts another: no watcher loop). A build writes none.
 */
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BuildSession } from '@tactiql/compiler';
import { build, createServer, type ViteDevServer } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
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
  writeFileSync(
    config,
    readFileSync(config, 'utf8').replace(
      "runtime: '@tactiql/runtime',",
      "runtime: '@tactiql/runtime',\n  snapshot: true,",
    ),
  );
  return root;
}

function edit(root: string, file: string, from: string, to: string): void {
  const path = join(root, 'src', file);
  const text = readFileSync(path, 'utf8');
  expect(text).toContain(from);
  writeFileSync(path, text.replace(from, to));
}

/** Waits for the snapshot file to hold a text (written after changes settle). */
function until(root: string, includes: string): Promise<string> {
  const file = join(root, SNAPSHOT);
  return lookUntil(
    () => (existsSync(file) ? readFileSync(file, 'utf8') : ''),
    (text) => text.includes(includes),
    { timeout: 60_000, every: 50 },
  );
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
  it('the dev server writes it at start and after a reader changes, a step at a time between requests', async () => {
    const root = project('dev');
    let session: BuildSession | undefined;
    const start = BuildSession.prototype.start;
    BuildSession.prototype.start = function (this: BuildSession, ...args: Parameters<BuildSession['start']>) {
      session = this;
      return start.apply(this, args);
    };
    const server = await serve(root).finally(() => {
      BuildSession.prototype.start = start;
    });
    // The server's requests over HTTP, as a browser sends them: how many steps of the write ran while each was in flight.
    const during: number[] = [];
    let arrived: (() => void) | undefined;
    const http = createHttpServer((request, response) => {
      const at = session!.snapshotSlices;
      expect(session!.snapshotPending).toBe(true);
      arrived?.();
      response.once('finish', () => during.push(session!.snapshotSlices - at));
      server.middlewares(request, response);
    });
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    try {
      // Started: written once the compiler is up (a server compiles on its first request, or its warmup).
      await server.transformRequest('/src/queries.ts');
      // A request while the first write is under way (a hold of the test's own keeps it under way until the request
      // comes): the plugin holds the write from then until the answer, so no step runs in between.
      await lookUntil(
        () => session!.snapshotSlices,
        (slices) => slices > 0 && session!.snapshotPending,
        { timeout: 60_000, every: 1 },
      );
      arrived = session!.hold();
      const response = await fetch(`http://127.0.0.1:${(http.address() as AddressInfo).port}/src/contact.ts?during`);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('viewerContact');
      expect(during).toEqual([0]);
      const first = await until(root, '# queries_viewerQuery');
      expect(first).toContain('# queries_viewerQuery · query · src/queries.ts');
      expect(first).not.toContain('email');
      edit(root, 'contact.ts', 'return user?.name;', 'return user?.email;');
      // What the server's watcher reports, now rather than when the file system gets to it.
      server.watcher.emit('change', join(root, 'src', 'contact.ts'));
      const second = await until(root, 'email');
      expect(second).toContain('    #@ read at src/contact.ts › viewerContact\n    email\n');
    } finally {
      await new Promise((resolve) => http.close(resolve));
      await server.close();
    }
  });

  it('the dev server writes it while a stream of events stays open', async () => {
    const root = project('stream');
    const server = await serve(root);
    // As a proxy answers a subscription over server-sent events: headers and a first event, and no end.
    server.middlewares.use('/events', (_request, response) => {
      response.setHeader('content-type', 'text/event-stream');
      response.write('data: {}\n\n');
    });
    const http = createHttpServer(server.middlewares);
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    const page = new AbortController();
    try {
      const events = await fetch(`http://127.0.0.1:${(http.address() as AddressInfo).port}/events`, {
        signal: page.signal,
      });
      expect(events.status).toBe(200);
      await server.transformRequest('/src/queries.ts');
      expect(await until(root, '# queries_viewerQuery')).toContain('# queries_viewerQuery');
    } finally {
      page.abort();
      await new Promise((resolve) => http.close(resolve));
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
      build: {
        write: false,
        lib: { entry: join(root, 'src', 'queries.ts'), formats: ['es'] },
        rollupOptions: { external: [/^@tactiql\//, /^@urql\//] },
      },
    });
    expect(existsSync(join(root, SNAPSHOT))).toBe(false);
  });
});
