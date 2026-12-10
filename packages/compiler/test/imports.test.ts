/**
 * What the compiler says about how modules import each other and what they import:
 * an import in other case than the file (NOGQL1260), Graphcache with documents stripped
 * (NOGQL1261), and two modules producing one name (NOGQL2001, naming the other file
 * relative to the root).
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, type BackendName, type NogqlConfig } from '../src/index.ts';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');

/** A project with the fixture's schema and the given modules under `src/`. */
function project(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-imports-')));
  for (const name of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(fixture, name), join(root, name));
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
  const compilerFor = async (files: Record<string, string>, config: Partial<NogqlConfig> = {}) => {
    const root = project(files);
    roots.push(root);
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, ...config }));
    compilers.push(compiler);
    return { root, compiler };
  };

  it('reports an import that names a file in other case, with the spelling on disk (NOGQL1260)', async (context) => {
    const { root, compiler } = await compilerFor({
      'TodoRow.ts': ROW,
      'page.ts': `import { startQuery } from './graphql';\nimport { TodoRow } from './todorow';\nexport function Page() {\n  return startQuery().todos({ limit: 1 }).map((todo) => TodoRow({ todo }));\n}\n`,
    });
    // Only a case-insensitive volume finds the file.
    if (!existsSync(join(root, 'src', 'todorow.ts'))) return context.skip();
    const page = join(root, 'src', 'page.ts');
    const casing = compiler.transform(page)!.diagnostics.filter((diagnostic) => diagnostic.code === 'NOGQL1260');
    expect(casing).toEqual([expect.objectContaining({ severity: 'error', file: page, line: 2 })]);
    expect(casing[0]!.message).toContain('Write "./TodoRow"');
    expect(compiler.check().diagnostics.filter((diagnostic) => diagnostic.code === 'NOGQL1260')).toHaveLength(1);
    expect(compiler.miscasedImports(page)).toEqual([join(root, 'src', 'todorow.ts')]);
  });

  it('reports Graphcache in a project that strips documents (NOGQL1261)', async () => {
    const files = {
      'client.ts': `import { cacheExchange } from '@urql/exchange-graphcache';\nexport const exchange = cacheExchange;\n`,
      'page.ts': `import { startQuery } from './graphql';\nexport function Page() {\n  return startQuery().todos({ limit: 1 }).map((todo) => todo.text);\n}\n`,
    };
    const stripped = await compilerFor(files, { persisted: { manifest: 'persisted-operations.json', stripDocuments: true } });
    const client = join(stripped.root, 'src', 'client.ts');
    const found = stripped.compiler.check().diagnostics.filter((diagnostic) => diagnostic.code === 'NOGQL1261');
    expect(found).toEqual([expect.objectContaining({ severity: 'error', file: client, line: 1 })]);
    expect(found[0]!.message).toContain('stripDocuments: true');
    expect(stripped.compiler.transform(client)!.diagnostics.map((diagnostic) => diagnostic.code)).toContain('NOGQL1261');
    // A build that keeps the documents (a dev server) says nothing.
    expect(stripped.compiler.transform(client, undefined, { stripDocuments: false })!.diagnostics).toEqual([]);

    const production = await compilerFor(files, { persisted: { manifest: 'persisted-operations.json', stripDocuments: 'production' } });
    const [message] = production.compiler.check().diagnostics.filter((diagnostic) => diagnostic.code === 'NOGQL1261').map((diagnostic) => diagnostic.message);
    expect(message).toContain("stripDocuments: 'production'");
    expect(message).toContain('of production builds');

    const kept = await compilerFor(files, { persisted: { manifest: 'persisted-operations.json' } });
    expect(kept.compiler.check().diagnostics.filter((diagnostic) => diagnostic.code === 'NOGQL1261')).toEqual([]);
  });

  it('names the other module of a duplicate name relative to the root (NOGQL2001)', async () => {
    const page = `import { startQuery } from '../graphql';\nexport function Page() {\n  return startQuery().todos({ limit: 1 }).map((todo) => todo.text);\n}\n`;
    const { root, compiler } = await compilerFor({ 'a/list.ts': page, 'b/list.ts': page.replace('todo.text', 'todo.id') });
    const messages = compiler.check().diagnostics.filter((diagnostic) => diagnostic.code === 'NOGQL2001').map((diagnostic) => diagnostic.message);
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.join('\n')).toMatch(/also produced by src\/[ab]\/list\.ts\./);
    expect(messages.join('\n')).not.toContain(root);
  });
});
