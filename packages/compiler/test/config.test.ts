import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { BuildSession, Compiler, loadConfig, resolveConfig, RUNTIME_ENTRIES } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'tactiql-config-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A project of its own: the generated module is written into it. */
function project(name: string, runtime: string): string {
  const root = join(scratch, name);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'schema.graphql'), 'type Query { hello: String }\n');
  writeFileSync(
    join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', target: 'es2022', noEmit: true },
      include: ['src'],
    }),
  );
  writeFileSync(join(root, 'src', 'runtime.ts'), runtime);
  return root;
}

describe('a config loaded again in a running process', () => {
  it('watches the JavaScript file a relative require loads, even when a TypeScript sibling exists', async () => {
    const root = join(realpathSync(scratch), 'commonjs');
    mkdirSync(root);
    writeFileSync(join(root, 'package.json'), '{"type":"commonjs"}');
    writeFileSync(join(root, 'tactiql.config.js'), "module.exports = { schema: require('./settings') };\n");
    const shared = join(root, 'settings.js');
    const session = new BuildSession();
    try {
      await expect(session.start(root, { serve: true, production: false })).rejects.toThrow('settings');
      expect(session.startupFiles).toContain(shared);
    } finally {
      session.close({ manifest: false });
    }
    writeFileSync(shared, "module.exports = 'first.graphql';\n");
    writeFileSync(join(root, 'settings.ts'), "export default 'other.graphql';\n");
    const first = await loadConfig(root);
    expect(first.configFiles).toContain(shared);
    expect(first.schema).toEqual([join(root, 'first.graphql')]);
    writeFileSync(shared, "module.exports = 'second.graphql';\n");
    expect((await loadConfig(root)).schema).toEqual([join(root, 'second.graphql')]);
  });

  it('reads edits to its imports after both successful and failed loads', async () => {
    const root = join(scratch, 'reload');
    mkdirSync(root);
    const entry = join(root, 'tactiql.config.mjs');
    const shared = join(root, 'settings.mjs');
    writeFileSync(entry, "import schema from './settings.mjs';\nexport default { schema };\n");
    const first = "export default 'first.graphql';\n";
    writeFileSync(shared, first);
    expect((await loadConfig(root)).schema).toEqual([join(root, 'first.graphql')]);
    writeFileSync(shared, "console.log('loading project settings');\nexport default 'second.graphql';\n");
    expect((await loadConfig(root)).schema).toEqual([join(root, 'second.graphql')]);
    writeFileSync(shared, first);
    expect((await loadConfig(root)).schema).toEqual([join(root, 'first.graphql')]);

    // Node caches a module that threw on its very first import, too.
    const broken = join(root, 'broken.mjs');
    writeFileSync(broken, "throw new Error('incomplete config');\n");
    await expect(loadConfig(root, broken)).rejects.toThrow('incomplete config');
    writeFileSync(broken, "export default { schema: 'fixed.graphql' };\n");
    expect((await loadConfig(root, broken)).schema).toEqual([join(root, 'fixed.graphql')]);
  });
});

describe('runtime setting', () => {
  it('lists the entries of @tactiql/runtime when it names one that does not exist', () => {
    expect(() => resolveConfig({ schema: 'schema.graphql', runtime: '@tactiql/runtime/standalon' }, scratch)).toThrow(
      'tactiql: "runtime" is "@tactiql/runtime/standalon", which is not an entry of @tactiql/runtime. ' +
        'Set "runtime" to "@tactiql/runtime/react" (React; the default), "@tactiql/runtime/preact" (Preact), "@tactiql/runtime" ' +
        '(no view library: definitions and connect(), for Workers and scripts), or to a module of your own that exports the same functions and types.',
    );
    // The package itself has no hooks: the generated module then has definitions and connect() only.
    expect(resolveConfig({ schema: 'schema.graphql', runtime: '@tactiql/runtime' }, scratch).runtime).toBe(
      '@tactiql/runtime',
    );
  });

  it('knows every entry of the runtime package that the generated module can import from', () => {
    const exports = JSON.parse(readFileSync(join(here, '..', '..', 'runtime', 'package.json'), 'utf8'))
      .exports as Record<string, unknown>;
    // `./package.json` is for tools that read the package's version. `./testing` has fixtures for tests: it starts no queries, and is no runtime for the generated module;
    // `./insert-html` and `./request` are where a framework puts its HTML streaming hook, its render store and
    // `after()` (Next.js's), for `<Hydrate>`. `./feeds`, `./mutations`, `./lists`, `./patches`, `./names`, `./later`, `./lazy-code` and `./api-calls` are features compiled code installs where they are used (features.ts);
    // `./graphcache` is the normalized cache an app opts into in its client's exchanges.
    expect(Object.keys(RUNTIME_ENTRIES).sort()).toEqual(
      Object.keys(exports)
        .filter((entry) => entry !== './package.json')
        .filter(
          (entry) =>
            RUNTIME_ENTRIES[`@tactiql/runtime${entry.slice(1)}`] ||
            !/testing|signals|insert-html|request|feeds|mutations|lists|patches|names|later|lazy-code|api-calls|graphcache/.test(
              entry,
            ),
        )
        .map((entry) => `@tactiql/runtime${entry.slice(1)}`)
        .sort(),
    );
  });

  it('rejects a module of your own that lacks what the generated module imports', async () => {
    const partial = project('partial', 'export function startQuery(): never { throw new Error(); }\n');
    await expect(
      Compiler.create(
        resolveConfig({ root: partial, schema: 'schema.graphql', runtime: './runtime', backend: 'typescript' }),
      ),
    ).rejects.toThrow(
      'tactiql: the runtime "./runtime" does not export useAction, defineQuery, definePages, startPages, refetch, errorsOf, isStale, isRefreshing, connect, FetchOptions, ' +
        'WatchState, Watching, Pages, PreviousPages, PagesOptions, QueryErrorEntry, QueryOptions, RefetchOptions, Client, QueryBoundary, which the generated module imports.',
    );
    const complete = project(
      'complete',
      [
        'export function startQuery(): never { throw new Error(); }',
        'export const startPages = startQuery, refetch = startQuery, defineQuery = startQuery, definePages = startQuery, connect = startQuery;',
        'export const errorsOf = startQuery, isStale = startQuery, isRefreshing = startQuery, useAction = startQuery;',
        'export const QueryBoundary = startQuery;',
        'export type Pages<T> = { pages: T[] };',
        'export type PreviousPages<T> = { pages: T[] };',
        'export type PagesOptions = {};',
        'export type QueryErrorEntry = {};',
        'export type QueryOptions = {};',
        'export type RefetchOptions = {};',
        'export type FetchOptions = {};',
        'export type WatchState<T> = { data: T | undefined };',
        'export type Watching<A> = { update(arg: A): void };',
        'export type Client = {};',
      ].join('\n'),
    );
    const compiler = await Compiler.create(
      resolveConfig({ root: complete, schema: 'schema.graphql', runtime: './runtime', backend: 'typescript' }),
    );
    compiler.close();
  });
});
