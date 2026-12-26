/**
 * The Vite dev server keeps transformed modules in its module graph, and a restart
 * starts from scratch: a module whose output depends on another one (a definition on
 * its readers, a component on its children) must be transformed again when that one
 * changes, also when it starts depending on it.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, createServerModuleRunner, type Plugin, type ViteDevServer } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import tactiql from '../src/index.ts';
import { projectFiles, unwatched, viteWatch, watched } from './watching.ts';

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

async function serve(root: string, warnings?: string[], plugins: Plugin[] = []): Promise<ViteDevServer> {
  const quiet = () => {};
  const server = await createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    ...(warnings
      ? {
          customLogger: {
            info: quiet,
            warn: (message: string) => void warnings.push(message),
            warnOnce: (message: string) => void warnings.push(message),
            error: quiet,
            clearScreen: quiet,
            hasErrorLogged: () => false,
            hasWarned: false,
          },
        }
      : {}),
    appType: 'custom',
    plugins: [tactiql(), ...plugins],
    // Polling (see watching.ts): what the watcher reports does not wait on the machine's file events.
    server: { middlewareMode: true, ws: false, watch: viteWatch },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  // An edit before the watcher has the file is never reported (see `watched`).
  expect(
    await watched(server.watcher, projectFiles(root), 20_000),
    `not watched: ${unwatched(server.watcher, projectFiles(root)).join(', ')}`,
  ).toBe(true);
  return server;
}

/** The document a module's compiled output embeds. */
async function document(server: ViteDevServer, file: string): Promise<string> {
  const result = await server.transformRequest(`/src/${file}`);
  return /"document":\s*"((?:[^"\\]|\\.)*)"/.exec(result!.code)![1]!;
}

/** Waits for the watcher to report the change and the module to be transformed again. */
function until(read: () => Promise<string>, includes: string): Promise<string> {
  return lookUntil(read, (text) => text.includes(includes), { timeout: 60_000, every: 50 });
}

describe('vite dev server', { timeout: compileLimit(5) }, () => {
  it('prints a note once, on the save that brings it, not again on every rebuild while it stays', async () => {
    const root = project('notes');
    const guarded = (marker: string, extra = '') =>
      [
        "import type { Client } from '@urql/core';",
        "import { badge } from './badge';",
        "import { connect } from './graphql';",
        `export const marker = '${marker}';`,
        'export async function guarded(client: Client) {',
        '  const user = await connect(client).query((query) => query.viewer);',
        `  return user && user.handle === 'ada' ? badge(user) : '';`,
        '}',
        extra,
      ].join('\n');
    writeFileSync(join(root, 'src', 'guarded.ts'), guarded('one'));
    const warnings: string[] = [];
    const server = await serve(root, warnings);
    const code = async () => (await server.transformRequest('/src/guarded.ts'))!.code;
    const notes = () => warnings.filter((warning) => warning.includes('TACTIQL1342'));
    try {
      expect(await code()).toContain('"one"');
      expect(notes()).toEqual([expect.stringContaining(`TACTIQL1342: "user.handle === 'ada'" is query data`)]);
      // Saved again with the guard still there: compiled again, not printed again.
      writeFileSync(join(root, 'src', 'guarded.ts'), guarded('two'));
      expect(await until(code, '"two"')).toContain('"two"');
      expect(notes()).toHaveLength(1);
      // A save that brings a second one prints that one.
      writeFileSync(
        join(root, 'src', 'guarded.ts'),
        '// A line above moves the first note: it is not new.\n' +
          guarded(
            'three',
            [
              'export async function other(client: Client) {',
              '  const user = await connect(client).query((query) => query.viewer);',
              "  return user && user.handle === 'bob' ? badge(user) : '';",
              '}',
              '',
            ].join('\n'),
          ),
      );
      expect(await until(code, '"three"')).toContain('"three"');
      expect(notes()).toHaveLength(2);
      expect(notes()[1]).toContain(`"user.handle === 'bob'" is query data`);
    } finally {
      await server.close();
    }
  });

  it('transforms a definition and a parent again when a reader or a child changes, or a module starts reading', async () => {
    const root = project('live');
    const server = await serve(root);
    try {
      expect(await document(server, 'queries.ts')).not.toContain('email');
      expect(await document(server, 'card.ts')).not.toContain('email');
      edit(root, 'contact.ts', 'return user?.name;', 'return user?.email;');
      expect(await until(() => document(server, 'queries.ts'), 'email')).toContain('email');
      // Vite reports two different saves that kept the same modification
      // time. Each save can also be reported by more than one environment.
      const reportBadge = () => {
        const path = join(root, 'src', 'badge.ts');
        const saved = new Date('2024-01-02T03:04:05Z');
        utimesSync(path, saved, saved);
        server.watcher.emit('change', path);
      };
      edit(root, 'badge.ts', '${user.name}', '${user.email}');
      reportBadge();
      expect(await until(() => document(server, 'card.ts'), 'email')).toContain('email');

      // A module that did not run the definition starts to: it was not a dependency of it.
      expect(await document(server, 'queries.ts')).not.toContain('handle');
      edit(
        root,
        'badge.ts',
        'export function badge',
        [
          "import type { Client } from '@urql/core';",
          "import { connect } from './graphql';",
          "import { viewer } from './queries';",
          'export async function viewerHandle(client: Client) {',
          '  return (await connect(client).fetch(viewer))?.handle;',
          '}',
          'export function badge',
        ].join('\n'),
      );
      reportBadge();
      expect(await until(() => document(server, 'queries.ts'), 'handle')).toContain('handle');
    } finally {
      await server.close();
    }
  });

  it('a live query: a reader edited in another module changes its document, and the module as loaded again asks for the new field', async () => {
    const root = project('signals');
    writeFileSync(
      join(root, 'tactiql.config.ts'),
      "export default { schema: 'schema.graphql', runtime: '@tactiql/runtime', signals: true };\n",
    );
    writeFileSync(
      join(root, 'src', 'live.ts'),
      [
        "import { connect } from './graphql';",
        "import { viewer } from './queries';",
        "import { client } from './server';",
        'export const current = connect(client()).live(viewer);',
        '',
      ].join('\n'),
    );
    writeFileSync(
      join(root, 'src', 'liveReader.ts'),
      "import { current } from './live';\nexport { current };\nexport const read = () => current.data.value?.name;\n",
    );
    const server = await serve(root);
    // What a page holds: the reader module, and through it the live query, run in the dev server.
    const load = async () => {
      // One load: the live query the reader reads. Two loads are two instances when the
      // dev server invalidated the module between them (a watcher event), and the test
      // would wait for one while the reader reads the other.
      const reader = (await server.ssrLoadModule('/src/liveReader.ts')) as {
        read(): unknown;
        current: {
          data: { peek(): unknown; subscribe(fn: () => void): () => void };
          error: { value: Error | undefined; peek(): Error | undefined; subscribe(fn: () => void): () => void };
        };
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

  it('a hot update of a module disposes its live queries; the module that reads them runs again with the new ones', async () => {
    const root = project('hot');
    writeFileSync(
      join(root, 'tactiql.config.ts'),
      "export default { schema: 'schema.graphql', runtime: '@tactiql/runtime', signals: true };\n",
    );
    writeFileSync(
      join(root, 'src', 'live.ts'),
      [
        "import { connect } from './graphql';",
        "import { viewer } from './queries';",
        "import { client } from './server';",
        'export const current = connect(client()).live(viewer);',
        '',
      ].join('\n'),
    );
    // Another module that reads it: the update reaches it through its import of live.ts,
    // and it accepts it (runs again).
    writeFileSync(
      join(root, 'src', 'shown.ts'),
      [
        "import { current } from './live';",
        'export const read = () => current.data.value?.name;',
        'if (import.meta.hot) import.meta.hot.accept();',
        '',
      ].join('\n'),
    );
    type Live = {
      data: { value: { name?: string } | undefined; subscribe(fn: () => void): () => void };
      loading: { value: boolean };
      dispose(): void;
    };
    const server = await serve(root);
    const runner = createServerModuleRunner(server.environments.ssr);
    const loaded = async (live: Live) => {
      await lookUntil(
        () => !live.loading.value && !!live.data.value,
        (done) => done,
        { timeout: 30_000, every: 20 },
      );
      return live.data.value?.name;
    };
    try {
      // What the dev server serves: the module disposes its live query when it is replaced.
      const served = (await server.transformRequest('/src/live.ts'))!.code;
      expect(served).toMatch(/import\.meta\.hot\.data\.tactiqlLive = \[current\]/);
      expect((await server.transformRequest('/src/shown.ts'))!.code).not.toContain('tactiqlLive');

      const live = async () => ((await runner.import('/src/live.ts')) as { current: Live }).current;
      const shown = (await runner.import('/src/shown.ts')) as { read(): unknown };
      const old = await live();
      // What a page's effect does: it watches the live query, which starts it.
      const stops = [old.data.subscribe(() => {})];
      expect(await loaded(old)).toBe('Ada');
      expect(shown.read()).toBe('Ada');
      let disposed = 0;
      const dispose = old.dispose.bind(old);
      old.dispose = () => {
        disposed++;
        dispose();
      };

      edit(root, 'live.ts', 'export const current', '// Edited.\nexport const current');
      const replaced = await lookUntil(live, (current) => current !== old, { timeout: 30_000, every: 50 });
      expect(replaced).not.toBe(old);
      expect(disposed).toBe(1);
      stops.push(replaced.data.subscribe(() => {}));
      // The new module's live query is the one the module that reads it holds now.
      const again = (await runner.import('/src/shown.ts')) as { read(): unknown };
      expect(await loaded(replaced)).toBe('Ada');
      expect(again.read()).toBe('Ada');
      // The replaced one keeps what it showed, and starts nothing any more.
      expect(old.data.value?.name).toBe('Ada');
      expect(old.loading.value).toBe(false);
      for (const stop of stops) stop();
    } finally {
      await runner.close();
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

  it('reloads a module whose import resolved nowhere (TACTIQL1160) when the file it imports is created, and its document has the field', async () => {
    // The import of ./contactLine names no file: the callee is typed any, handed the user, and what it reads is lost
    // (TACTIQL1160). Creating the file is a change of no file the module imported, and Vite reloads only the modules that
    // failed in its own resolution then (the tactiql error came first): the compiler lists where the file could appear.
    const root = project('appears');
    const reloaded: string[] = [];
    let created = false;
    const record: Plugin = {
      name: 'record-hot-updates',
      enforce: 'post',
      hotUpdate({ modules }) {
        // Any update after the file is created: the compiler finds a file the project's directories hold that it
        // has not seen whatever change it hears of, and a late event of the copy (macOS's under load) can come first.
        if (created && this.environment.name === 'client')
          reloaded.push(...modules.flatMap((module) => (module.file ? [module.file.slice(root.length + 1)] : [])));
      },
    };
    writeFileSync(
      join(root, 'src', 'later.ts'),
      [
        "import type { Client } from '@urql/core';",
        "import { connect } from './graphql';",
        "import { contactLine } from './contactLine';",
        'export async function later(client: Client) {',
        '  const user = await connect(client).query((query) => query.viewer);',
        "  return user ? contactLine(user) : '';",
        '}',
      ].join('\n'),
    );
    const server = await serve(root, undefined, [record]);
    const transformed = async () => {
      try {
        return (await server.transformRequest('/src/later.ts'))!.code;
      } catch (error) {
        return String((error as Error).message);
      }
    };
    try {
      const before = await transformed();
      expect(before).toContain('TACTIQL1160');
      expect(before).toContain("the module './contactLine' it is imported from does not resolve");
      writeFileSync(
        join(root, 'src', 'contactLine.ts'),
        "import type { User } from './graphql';\nexport const contactLine = (user: User) => `@${user.handle}`;\n",
      );
      created = true;
      await lookUntil(
        () => reloaded.includes('src/later.ts'),
        (done) => done,
        { timeout: 30_000, every: 50 },
      );
      expect(reloaded).toContain('src/later.ts');
      const after = await transformed();
      expect(after).not.toContain('TACTIQL1160');
      expect(/"document":\s*"((?:[^"\\]|\\.)*)"/.exec(after)?.[1]).toContain('handle');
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
