/**
 * The Vite dev server keeps transformed modules in its module graph, and a restart
 * starts from scratch: a module whose output depends on another one (a definition on
 * its readers, a component on its children) must be transformed again when that one
 * changes, also when it starts depending on it.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import nogql from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
// Inside the package, so the project resolves the runtime.
const scratch = join(here, '.scratch', `dev-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function project(name: string): string {
  const root = join(scratch, name);
  mkdirSync(scratch, { recursive: true });
  cpSync(join(here, 'vitest-fixture'), root, { recursive: true });
  return root;
}

function edit(root: string, file: string, from: string, to: string): void {
  const path = join(root, 'src', file);
  const text = readFileSync(path, 'utf8');
  expect(text).toContain(from);
  writeFileSync(path, text.replace(from, to));
}

function serve(root: string): Promise<ViteDevServer> {
  return createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    plugins: [nogql()],
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
}

/** The document a module's compiled output embeds. */
async function document(server: ViteDevServer, file: string): Promise<string> {
  const result = await server.transformRequest(`/src/${file}`);
  return /"document":\s*"((?:[^"\\]|\\.)*)"/.exec(result!.code)![1]!;
}

/** Waits for the watcher to report the change and the module to be transformed again. */
async function until(read: () => Promise<string>, includes: string): Promise<string> {
  for (const started = Date.now(); ;) {
    const text = await read();
    if (text.includes(includes) || Date.now() - started > 60_000) return text;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('vite dev server', { timeout: 180_000 }, () => {
  it('transforms a definition and a parent again when a reader or a child changes, or a module starts reading', async () => {
    const root = project('live');
    const server = await serve(root);
    try {
      expect(await document(server, 'queries.ts')).not.toContain('email');
      expect(await document(server, 'card.ts')).not.toContain('email');
      edit(root, 'contact.ts', 'return user?.name;', 'return user?.email;');
      expect(await until(() => document(server, 'queries.ts'), 'email')).toContain('email');
      edit(root, 'badge.ts', '${user.name}', '${user.email}');
      expect(await until(() => document(server, 'card.ts'), 'email')).toContain('email');

      // A module that did not run the definition starts to: it was not a dependency of it.
      expect(await document(server, 'queries.ts')).not.toContain('handle');
      edit(root, 'badge.ts', 'export function badge', [
        "import type { Client } from '@urql/core';",
        "import { connect } from './graphql';",
        "import { viewer } from './queries';",
        'export async function viewerHandle(client: Client) {',
        '  return (await connect(client).fetch(viewer))?.handle;',
        '}',
        'export function badge',
      ].join('\n'));
      expect(await until(() => document(server, 'queries.ts'), 'handle')).toContain('handle');
    } finally {
      await server.close();
    }
  });

  it('a live query: a reader edited in another module changes its document, and the module as loaded again asks for the new field', async () => {
    const root = project('signals');
    writeFileSync(join(root, 'nogql.config.ts'), "export default { schema: 'schema.graphql', runtime: '@nogql/runtime', signals: true };\n");
    writeFileSync(join(root, 'src', 'live.ts'), [
      "import { connect } from './graphql';",
      "import { viewer } from './queries';",
      "import { client } from './server';",
      'export const current = connect(client()).live(viewer);',
      '',
    ].join('\n'));
    writeFileSync(join(root, 'src', 'liveReader.ts'), "import { current } from './live';\nexport { current };\nexport const read = () => current.data.value?.name;\n");
    const server = await serve(root);
    // What a page holds: the reader module, and through it the live query, run in the dev server.
    const load = async () => {
      // One load: the live query the reader reads. Two loads are two instances when the
      // dev server invalidated the module between them (a watcher event), and the test
      // would wait for one while the reader reads the other.
      const reader = (await server.ssrLoadModule('/src/liveReader.ts')) as {
        read(): unknown;
        current: { data: { peek(): unknown; subscribe(fn: () => void): () => void }; error: { value: Error | undefined; peek(): Error | undefined; subscribe(fn: () => void): () => void } };
      };
      const { current } = reader;
      // The state the test means: an answer, data or an error (which fails it with its message).
      let answer: () => void = () => {};
      const answered = new Promise<void>((resolve) => (answer = resolve));
      const check = () => {
        if (current.data.peek() !== undefined || current.error.peek() !== undefined) answer();
      };
      const stops = [current.data.subscribe(check), current.error.subscribe(check)];
      await answered;
      expect(current.error.value).toBeUndefined();
      const value = reader.read();
      for (const stop of stops) stop();
      return value;
    };
    try {
      expect(await document(server, 'queries.ts')).toContain('name');
      expect(await load()).toBe('Ada');
      edit(root, 'liveReader.ts', 'current.data.value?.name', 'current.data.value?.email');
      expect(await until(() => document(server, 'queries.ts'), 'email')).toContain('email');
      expect(await load()).toBe('ada@example.com');
    } finally {
      await server.close();
    }
  });

  it('transforms the modules again when the schema changes', async () => {
    const root = project('schema');
    const server = await serve(root);
    const settings = async () => /settings \{[^}]*/.exec(await document(server, 'queries.ts'))![0];
    try {
      expect(await settings()).not.toContain(' id\\n');
      // Nothing in the source changes; Settings gets an id, which every selection of it includes.
      const schema = join(root, 'schema.graphql');
      writeFileSync(schema, readFileSync(schema, 'utf8').replace('type Settings {', 'type Settings {\n  id: ID!'));
      expect(await until(settings, ' id\\n')).toContain(' id\\n');
    } finally {
      await server.close();
    }
  });

  it('starts from the files as they are after a restart', async () => {
    const root = project('restart');
    const server = await serve(root);
    try {
      expect(await document(server, 'queries.ts')).not.toContain('email');
      await server.watcher.close();
      edit(root, 'contact.ts', 'return user?.name;', 'return user?.email;');
      await server.restart();
      expect(await document(server, 'queries.ts')).toContain('email');
    } finally {
      await server.close();
    }
  });
});
