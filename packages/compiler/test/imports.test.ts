/**
 * What the compiler says about how modules import each other and what they import:
 * an import in other case than the file (TACTIQL1260), Graphcache with documents stripped
 * (TACTIQL1261) or in a config that does not say so (TACTIQL1251), and two modules producing one name (TACTIQL2001, naming the other file
 * relative to the root).
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, type BackendName, type TactiqlConfig } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');

/** A project with the fixture's schema and the given modules under `src/`. */
function project(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-imports-')));
  for (const name of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(fixture, name), join(root, name));
  mkdirSync(join(root, 'src'));
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, 'src', name)), { recursive: true });
    writeFileSync(join(root, 'src', name), text);
  }
  return root;
}

const ROW = `import type { Todo } from './graphql';\nexport function TodoRow({ todo }: { todo: Todo }) {\n  return todo.text;\n}\n`;

describe.each<BackendName>(['typescript', 'tsrs'])('imports on %s', (backend) => {
  const roots: string[] = [];
  const compilers: Compiler[] = [];
  afterAll(() => {
    for (const compiler of compilers) compiler.close();
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });
  const compilerFor = async (files: Record<string, string>, config: Partial<TactiqlConfig> = {}) => {
    const root = project(files);
    roots.push(root);
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, ...config }));
    compilers.push(compiler);
    return { root, compiler };
  };

  it('reports an import that names a file in other case, with the spelling on disk (TACTIQL1260)', async (context) => {
    const { root, compiler } = await compilerFor({
      'TodoRow.ts': ROW,
      'page.ts': `import { startQuery } from './graphql';\nimport { TodoRow } from './todorow';\nexport function Page() {\n  return startQuery().todos({ limit: 1 }).map((todo) => TodoRow({ todo }));\n}\n`,
    });
    // Only a case-insensitive volume finds the file.
    if (!existsSync(join(root, 'src', 'todorow.ts'))) return context.skip();
    const page = join(root, 'src', 'page.ts');
    const casing = compiler.transform(page)!.diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1260');
    expect(casing).toEqual([expect.objectContaining({ severity: 'error', file: page, line: 2 })]);
    expect(casing[0]!.message).toContain('Write "./TodoRow"');
    expect(compiler.check().diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1260')).toHaveLength(1);
    expect(compiler.miscasedImports(page)).toEqual([join(root, 'src', 'todorow.ts')]);
  });

  it('reports Graphcache in a project that strips documents (TACTIQL1261)', async () => {
    const files = {
      'client.ts': `import { cacheExchange } from '@urql/exchange-graphcache';\nexport const exchange = cacheExchange;\n`,
      'page.ts': `import { startQuery } from './graphql';\nexport function Page() {\n  return startQuery().todos({ limit: 1 }).map((todo) => todo.text);\n}\n`,
    };
    const stripped = await compilerFor(files, {
      graphcache: true,
      persisted: { manifest: 'persisted-operations.json', stripDocuments: true },
    });
    const client = join(stripped.root, 'src', 'client.ts');
    const found = stripped.compiler.check().diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1261');
    expect(found).toEqual([expect.objectContaining({ severity: 'error', file: client, line: 1 })]);
    expect(found[0]!.message).toContain('stripDocuments: true');
    expect(stripped.compiler.transform(client)!.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      'TACTIQL1261',
    );
    // A build that keeps the documents (a dev server) says nothing.
    expect(stripped.compiler.transform(client, undefined, { stripDocuments: false })!.diagnostics).toEqual([]);

    const production = await compilerFor(files, {
      graphcache: true,
      persisted: { manifest: 'persisted-operations.json', stripDocuments: 'production' },
    });
    const [message] = production.compiler
      .check()
      .diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1261')
      .map((diagnostic) => diagnostic.message);
    expect(message).toContain("stripDocuments: 'production'");
    expect(message).toContain('of production builds');

    const kept = await compilerFor(files, { graphcache: true, persisted: { manifest: 'persisted-operations.json' } });
    expect(kept.compiler.check().diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1261')).toEqual([]);
  });

  it('warns where the app sets up Graphcache and the config does not say so (TACTIQL1251)', async () => {
    const files = {
      'client.ts': `import { cacheExchange } from '@urql/exchange-graphcache';\nexport const exchange = cacheExchange;\n`,
      'client.test.ts': `import { cacheExchange } from '@urql/exchange-graphcache';\nexport const exchange = cacheExchange;\n`,
      'page.ts': `import { startQuery } from './graphql';\nexport function Page() {\n  return startQuery().todos({ limit: 1 }).map((todo) => todo.text);\n}\n`,
    };
    const said = async (config: Partial<TactiqlConfig>) => {
      const { root, compiler } = await compilerFor(files, config);
      return compiler
        .check()
        .diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1251')
        .map((diagnostic) => [
          diagnostic.severity,
          diagnostic.file.slice(root.length),
          diagnostic.line,
          diagnostic.recipe,
        ]);
    };
    // The module that makes the client, not the test: a test may try the other cache.
    expect(await said({})).toEqual([['warning', '/src/client.ts', 1, 'say-graphcache']]);
    expect(await said({ graphcache: true })).toEqual([]);
    expect(await said({ graphcache: false })).toEqual([]);
  });

  it('knows Graphcache by what an import resolves to, and takes its types alone for no use of it (TACTIQL1251)', async () => {
    const { root, compiler } = await compilerFor(
      {
        '../node_modules/@urql/exchange-graphcache/package.json': JSON.stringify({
          name: '@urql/exchange-graphcache',
          types: 'index.d.ts',
        }),
        '../node_modules/@urql/exchange-graphcache/index.d.ts':
          'export interface Cache { update(): void }\nexport declare function cacheExchange(options: object): unknown;\n',
        '../tsconfig.json': JSON.stringify({
          compilerOptions: {
            target: 'es2022',
            module: 'esnext',
            moduleResolution: 'bundler',
            strict: true,
            noEmit: true,
            paths: { '@app/cache': ['./node_modules/@urql/exchange-graphcache/index.d.ts'] },
          },
          include: ['src'],
        }),
        'mapped.ts': "import { cacheExchange } from '@app/cache';\nexport const exchange = cacheExchange({});\n",
        'lazy.ts': "export const exchange = () => import('@urql/exchange-graphcache');\n",
        'mixed.ts':
          "import { cacheExchange, type Cache } from '@urql/exchange-graphcache';\nexport const exchange = (cache: Cache) => [cache, cacheExchange({})];\n",
        'types.ts':
          "import type { Cache } from '@urql/exchange-graphcache';\nexport interface Shared { cache?: Cache }\n",
        'eachType.ts': "import { type Cache } from '@app/cache';\nexport interface Shared { cache?: Cache }\n",
        'inline.ts': "export type Shared = import('@urql/exchange-graphcache').Cache;\n",
        'handsOn.ts': "export type { Cache } from '@urql/exchange-graphcache';\n",
      },
      {},
    );
    const said = compiler
      .check()
      .diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1251')
      .map((diagnostic) => diagnostic.file.slice(root.length + 5));
    expect(said.sort()).toEqual(['lazy.ts', 'mapped.ts', 'mixed.ts']);
  });

  it('names the other module of a duplicate name relative to the root (TACTIQL2001)', async () => {
    const page = `import { startQuery } from '../graphql';\nexport function Page() {\n  return startQuery().todos({ limit: 1 }).map((todo) => todo.text);\n}\n`;
    // a/list.ts and b/list.ts are a_list and b_list; a.ts's function list_Page makes a_list_PageQuery too.
    const { root, compiler } = await compilerFor({
      'a/list.ts': page,
      'b/list.ts': page,
      'a.ts': page
        .replace("'../graphql'", "'./graphql'")
        .replace('function Page', 'function list_Page')
        .replace('todo.text', 'todo.id'),
    });
    const messages = compiler
      .check()
      .diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL2001')
      .map((diagnostic) => diagnostic.message);
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.join('\n')).toMatch(/Operation "a_list_PageQuery" is also produced by src\/(a\/list|a)\.ts\./);
    expect(messages.join('\n')).not.toContain(root);
    // In two directories they are told apart by them: a_list and b_list.
    const apart = await compilerFor({ 'a/list.ts': page, 'b/list.ts': page.replace('todo.text', 'todo.id') });
    const checked = apart.compiler.check();
    expect(checked.diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL2001')).toEqual([]);
    expect(checked.operations.map((operation) => operation.name).sort()).toEqual([
      'a_list_PageQuery',
      'b_list_PageQuery',
    ]);
  });

  it('reports two fragments whose paths give them one name, when a query uses both (TACTIQL2001)', async () => {
    // a/list.ts and b/list.ts are a_list and b_list: a/list.ts's Row(t) and a.ts's list_Row(t) are both a_list_Row_t.
    const row = (from: string, name: string, field: string) =>
      `import type { Todo } from '${from}';\nexport function ${name}(t: Todo) {\n  return t.${field};\n}\n`;
    const { compiler } = await compilerFor({
      'a/list.ts': row('../graphql', 'Row', 'text'),
      'b/list.ts': row('../graphql', 'Row', 'done'),
      'a.ts': row('./graphql', 'list_Row', 'id'),
      'both.ts': `import { startQuery } from './graphql';\nimport { Row } from './a/list';\nimport { list_Row } from './a';\nexport function Both() {\n  const todo = startQuery().todo({ id: '1' })!;\n  return [Row(todo), list_Row(todo)];\n}\n`,
    });
    const messages = compiler
      .check()
      .diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL2001')
      .map((diagnostic) => diagnostic.message);
    expect(messages.join('\n')).toMatch(
      /Two different fragments are named "a_list_Row_t" \(src\/a(\/list)?\.ts and src\/a(\/list)?\.ts\)/,
    );
  });
});
