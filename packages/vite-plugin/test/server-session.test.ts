/**
 * One compiler session behind a dev server's environments (the browser's, the server render's), and what is left of it
 * once the server closes. A module the save left behind (a shared subscription's) is sent to each environment that still
 * holds its old output, whoever asked for it in between; a closed server writes nothing more and ends its checker, and
 * one that restarted with the same plugin goes on.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type HotUpdateOptions, type Plugin } from 'vite';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import tactiql from '../src/index.ts';
import { startedSessions } from './started-sessions.ts';

const scratch = join(dirname(fileURLToPath(import.meta.url)), '.scratch', `server-session-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

const reader = (field: string) =>
  `import type { Todo } from './graphql';\nexport function read(todo: Todo) { return todo.${field}; }\n`;
const page = (field: string) =>
  `import { startQuery } from './graphql';\nexport function Page() { return startQuery().todo?.${field}; }\n`;

function project(name: string): string {
  const root = join(scratch, name);
  for (const [file, text] of Object.entries({
    'schema.graphql':
      'type Query { todo: Todo }\ntype Todo { id: ID! title: String! done: Boolean! note: String }\ntype Subscription { changed: Todo }\n',
    'tsconfig.json': JSON.stringify({
      compilerOptions: { target: 'es2022', module: 'esnext', moduleResolution: 'bundler', strict: true, noEmit: true },
      include: ['src'],
    }),
    'src/reader.ts': reader('title'),
    'src/page.ts': page('title'),
    'src/live.ts':
      "import { startSubscription } from './graphql';\nexport function Live() { return startSubscription().changed()?.id; }\n",
  })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

const serve = (root: string, plugin: Plugin) =>
  createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    plugins: [plugin],
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });

it.each([
  { name: 'nobody', asked: [], again: false, sent: ['client', 'ssr'] },
  { name: 'the server render', asked: ['ssr'], again: false, sent: ['client'] },
  { name: 'the browser', asked: ['client'], again: false, sent: ['ssr'] },
  { name: 'both', asked: ['client', 'ssr'], again: false, sent: [] },
  { name: 'the server render, before a save that does not change it', asked: ['ssr'], again: true, sent: ['client'] },
] as const)(
  'sends a subscription a save left behind to who still has the old one, asked for by $name',
  async ({ name, asked, again, sent }) => {
    const root = project(`behind-${name.replace(/\W/g, '')}`);
    const sessions = startedSessions();
    const plugin = tactiql({ config: { schema: 'schema.graphql', snapshot: false } });
    const heard = new Map<string, number>();
    const hot = plugin.hotUpdate as (this: unknown, options: HotUpdateOptions) => unknown;
    plugin.hotUpdate = function (this: unknown, options: HotUpdateOptions) {
      const result = hot.call(this, options);
      heard.set(options.file, (heard.get(options.file) ?? 0) + 1);
      return result as never;
    };
    const server = await serve(root, plugin);
    try {
      const { client, ssr } = server.environments;
      const url = '/src/live.ts';
      for (const environment of [client!, ssr!])
        expect((await environment.transformRequest(url))?.code).toContain('title');
      const reloads = [client!, ssr!].map((environment) => vi.spyOn(environment, 'reloadModule'));
      const session = sessions[0]!;
      const release = session.hold();
      const save = async (file: string, text: string) => {
        const path = join(root, 'src', file);
        writeFileSync(path, text);
        server.watcher.emit('change', path);
        // Once per environment.
        await lookUntil(
          () => heard.get(path) ?? 0,
          (times) => times === 2,
          { timeout: 30_000, every: 5 },
        );
      };
      await save('reader.ts', reader('done'));
      expect(session.behindModules()).toEqual([join(root, 'src/live.ts')]);
      for (const environment of asked)
        expect((await server.environments[environment]!.transformRequest(url))?.code).toContain('done');
      if (again) await save('page.ts', `${page('title')}export const more = 1;\n`);
      release();
      await lookUntil(
        () => session.behindPending,
        (pending) => !pending,
        { timeout: 30_000, every: 5 },
      );
      expect(
        reloads.flatMap((reload, index) =>
          reload.mock.calls.some(([module]) => module.url === url) ? [['client', 'ssr'][index]] : [],
        ),
      ).toEqual(sent);
    } finally {
      await server.close();
    }
  },
  compileLimit(2),
);

it.each([
  { name: 'nobody', asked: [] as const, sent: ['client', 'ssr'] },
  { name: 'the server render', asked: ['ssr'] as const, sent: ['client'] },
])(
  'sends a module served from its text to who holds it once another hands it data it refuses, asked for again by $name',
  async ({ name, asked, sent }) => {
    const root = project(`from-text-${name.replace(/\W/g, '')}`);
    // No type of the schema can be in it: what is wrong with it shows once `hands` is compiled.
    writeFileSync(
      join(root, 'src/runs.ts'),
      'export function run(get: () => { title: string }) {\n  const todo = get();\n  return todo.title;\n}\n',
    );
    writeFileSync(
      join(root, 'src/hands.ts'),
      "import { startQuery } from './graphql';\nimport { run } from './runs';\nexport function Hands() {\n  const { todo } = startQuery();\n  return run(() => todo!);\n}\n",
    );
    const sessions = startedSessions();
    const server = await serve(root, tactiql({ config: { schema: 'schema.graphql', snapshot: false } }));
    try {
      const { client, ssr } = server.environments;
      const url = '/src/runs.ts';
      for (const environment of [client!, ssr!])
        expect((await environment.transformRequest(url))?.code).toContain('title');
      const reloads = [client!, ssr!].map((environment) => vi.spyOn(environment, 'reloadModule'));
      const session = sessions[0]!;
      const release = session.hold();
      // The module that hands the data over says it too.
      await expect(client!.transformRequest('/src/hands.ts')).rejects.toMatchObject({
        message: expect.stringContaining('TACTIQL1056'),
      });
      expect(session.behindModules()).toEqual([join(root, 'src/runs.ts')]);
      for (const each of asked) {
        const environment = server.environments[each]!;
        for (const module of environment.moduleGraph.getModulesByFile(join(root, 'src/runs.ts'))!)
          environment.moduleGraph.invalidateModule(module);
        await expect(environment.transformRequest(url)).rejects.toMatchObject({
          message: expect.stringContaining('TACTIQL1056'),
        });
      }
      release();
      await lookUntil(
        () => session.behindPending,
        (pending) => !pending,
        { timeout: 30_000, every: 5 },
      );
      expect(
        reloads.flatMap((reload, index) =>
          reload.mock.calls.some(([module]) => module.url === url) ? [['client', 'ssr'][index]] : [],
        ),
      ).toEqual(sent);
      for (const environment of [client!, ssr!])
        await expect(environment.transformRequest(url)).rejects.toMatchObject({
          message: expect.stringContaining('TACTIQL1056'),
        });
    } finally {
      await server.close();
    }
  },
  compileLimit(2),
);

it(
  'a closed server ends its checker and writes no snapshot, also one a request still held back',
  async () => {
    const root = project('closed');
    const sessions = startedSessions();
    const open = () => serve(root, tactiql({ config: { schema: 'schema.graphql', snapshot: true } }));
    const old = await open();
    await old.transformRequest('/src/page.ts');
    const release = sessions[0]!.hold();
    sessions[0]!.scheduleSnapshot(0);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await old.close();
    expect(sessions[0]!.compiler).toBeUndefined();
    writeFileSync(join(root, 'src/page.ts'), page('done'));
    const fresh = await open();
    try {
      await fresh.transformRequest('/src/page.ts');
      sessions[1]!.flushSnapshot();
      const written = readFileSync(join(root, 'tactiql.operations.graphql'), 'utf8');
      expect(written).toMatch(/^\s*done$/m);
      release();
      expect(sessions[0]!.snapshotPending).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(readFileSync(join(root, 'tactiql.operations.graphql'), 'utf8')).toBe(written);
    } finally {
      await fresh.close();
    }
  },
  compileLimit(2),
);

it(
  'a server restarted with the same plugin still compiles, and hears of what a save left behind',
  async () => {
    const root = project('restarted');
    const sessions = startedSessions();
    const server = await serve(root, tactiql({ config: { schema: 'schema.graphql', snapshot: false } }));
    try {
      await server.transformRequest('/src/page.ts');
      // Vite starts the new server, on the same plugin, before it closes the old one.
      await server.restart();
      expect(new Set(sessions).size).toBe(1);
      expect(sessions[0]!.compiler).toBeDefined();
      expect(sessions[0]!.followUp).toBeDefined();
      expect((await server.transformRequest('/src/page.ts'))?.code).toContain('PageQuery');
    } finally {
      await server.close();
    }
    expect(sessions[0]!.compiler).toBeUndefined();
  },
  compileLimit(2),
);
