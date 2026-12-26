/**
 * `isRefreshing(target)`, the generated module's fourth helper beside `refetch`, `errorsOf` and
 * `isStale`: it takes the same targets and the compiler treats it the same. It reads nothing (the
 * operation is what it is without it), a definition's result named by its `const` is compiled
 * against the call (the handle), and data read from a query or received by a component is
 * TACTIQL1066, a definition's result that may not be an object away from its call TACTIQL1161.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig } from '../src/index.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { runtimeStub } from './projectRuntime.ts';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');

const files: Record<string, string> = {
  'Page.tsx': `import { isRefreshing, isStale, startQuery, startPages, type Todo } from './graphql';

export function Page() {
  const query = startQuery();
  const todo = query.todo({ id: '1' });
  return <p style={{ opacity: isRefreshing(query) ? 0.5 : 1 }}>{todo?.text} {String(isStale(query))}</p>;
}

export function Plain() {
  const query = startQuery();
  const todo = query.todo({ id: '1' });
  return <p style={{ opacity: 1 }}>{todo?.text} {String(isStale(query))}</p>;
}

export function Feed() {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 10, offset }), (page, offset = 0) => (page.length ? offset + 10 : null));
  return <ul aria-busy={isRefreshing(feed)}>{feed.pages.flat().map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}

export function Row({ todo }: { todo: Todo }) {
  return <li aria-busy={isRefreshing(todo)}>{todo.text}</li>;
}
`,
  'Definition.tsx': `import { defineQuery, isRefreshing, startQuery } from './graphql';

const todoText = defineQuery((query, id: string) => query.todo({ id })?.text ?? null);

export function OnTheConst({ id }: { id: string }) {
  const text = startQuery(todoText, id);
  return <p aria-busy={isRefreshing(text)}>{text}</p>;
}
`,
  'Copied.tsx': `import { defineQuery, isRefreshing, startQuery } from './graphql';

const todoText = defineQuery((query, id: string) => query.todo({ id })?.text ?? null);

export function Copied({ id }: { id: string }) {
  let text = startQuery(todoText, id);
  const copy = text;
  return <p aria-busy={isRefreshing(copy)}>{text}</p>;
}
`,
};

describe('isRefreshing in the generated module and the compiler', () => {
  let root: string;
  let compiler: Compiler;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'tactiql-refreshing-'));
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
    copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, 'src', name), text);
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' }));
  }, compileLimit(6));
  afterAll(() => {
    compiler?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const transform = (name: string) => compiler.transform(join(root, 'src', name))!;

  it('exports isRefreshing beside isStale, taking what startQuery() or startPages() returned', () => {
    const generated = readFileSync(join(root, 'src', 'graphql.ts'), 'utf8');
    expect(generated).toContain('isRefreshing as $isRefreshing');
    expect(generated).toContain('export const isRefreshing: (target: unknown) => boolean = $isRefreshing as never;');
  });

  it('reads nothing: the query is the same with it and without it', () => {
    const { operations, diagnostics } = transform('Page.tsx');
    const document = (name: string) =>
      operations.find((operation) => operation.name === name)!.document.replace(new RegExp(name, 'g'), '');
    expect(document('PageQuery')).toBe(document('Page_PlainQuery'));
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message.slice(0, 80)}`,
      ),
    ).toEqual(['21:38 TACTIQL1066 isRefreshing() takes what startQuery() or startPages() returned (or a hook retur']);
  });

  it("compiles it against the call on a definition result's const, and names the value elsewhere TACTIQL1161", () => {
    const { code, diagnostics: none } = transform('Definition.tsx');
    expect(none).toEqual([]);
    expect(code).toContain(
      'const $tactiqlQuery_text = {}, text = startQuery(todoText, id, undefined, $tactiqlQuery_text);',
    );
    expect(code).toContain('isRefreshing($tactiqlQuery_text)');
    const { diagnostics } = transform('Copied.tsx');
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message.slice(0, 50)}`,
      ),
    ).toEqual(['8:37 TACTIQL1161 isRefreshing() finds what it asks about by the obj']);
  });
});
