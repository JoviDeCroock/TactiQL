/**
 * `<Later>`: one response delivered in parts (fixtures/later). A fragment spread at a JSX site
 * inside the generated module's `<Later>` is `...F @defer(label: "<Function>_<Component>")`; the
 * operation's artifact has its parts and the compiled `<Later>` is handed `$parts`, the objects its
 * parts arrive on. Reads inside it in the parent's render (NOGQL1344), a `<Later>` that defers
 * nothing (NOGQL1345), parts step 1 does not build (NOGQL1346) and a schema without `@defer`
 * (NOGQL1347) are said.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema, parse, validate } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Compiler, diffJson, diffSnapshots, fieldModules, formatDiff, operationFields, parseSnapshot, readIndex, renderSnapshot, resolveConfig, snapshotOf, why,
  type BackendName, type NogqlConfig,
} from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'later');
const module = (name: string) => join(root, 'src', 'later', `${name}.tsx`);
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

describe.each<BackendName>(['typescript', 'tsrs'])('<Later> on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
  }, 300_000);
  afterAll(() => compiler.close());

  const transform = (name: string) => compiler.transform(module(name))!;
  const documents = (name: string) => Object.fromEntries(transform(name).operations.map((operation) => [operation.name, flat(operation.document)]));
  const diagnostics = (name: string) => transform(name).diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.line}:${diagnostic.column}`);

  it('spreads the fragment of a component inside <Later> with @defer, its label <Function>_<Component>', () => {
    const result = transform('page');
    expect(result.diagnostics).toEqual([]);
    expect(flat(result.operations[0]!.document)).toBe(
      'query page_TodoPageQuery($id: ID!) { todo_ddac779b: todo(id: $id) { __typename id text ...page_Comments_todo @defer(label: "TodoPage_Comments") } } ' +
      'fragment page_Comments_todo on Todo { __typename comments_eff763b6: comments(first: 20) { __typename body id } id }');
    // The parts of the operation, and what <Later> is handed.
    expect(result.operations[0]!.parts).toEqual([{ label: 'TodoPage_Comments', fragment: 'page_Comments_todo', path: ['todo_ddac779b'] }]);
    expect(result.code).toContain('"parts":[{"label":"TodoPage_Comments","fragment":"page_Comments_todo","path":["todo_ddac779b"]}]');
    expect(result.code).toContain('$parts={[{ label: "TodoPage_Comments", of: todo, has: ["comments_eff763b6"] }]}>');
    // The label is in the document, so in the persisted id; the sent text is urql's.
    expect(result.operations[0]!.sent).toContain('...page_Comments_todo @defer(label: \n"TodoPage_Comments")');
  });

  it('a row with <Later> is one part per row; a list mapped inside <Later>; two sites; @include and @defer together', () => {
    expect(documents('list')).toEqual({
      list_TodoListQuery: expect.stringContaining('fragment list_Row_todo on Todo { __typename id text ...list_Comments_todo @defer(label: "Row_Comments") }'),
      list_MappedQuery: expect.stringContaining('todos { __typename id ...list_Comments_todo @defer(label: "Mapped_Comments") }'),
      list_TwoQuery: expect.stringContaining('id text ...list_Comments_todo @defer(label: "Two_Comments") ...list_Comments_todo @defer(label: "Two_Comments_2") }'),
      list_OpenQuery: expect.stringContaining('...list_Comments_todo @include(if: $open) @defer(label: "Open_Comments")'),
    });
    const result = transform('list');
    expect(Object.fromEntries(result.operations.map((operation) => [operation.name, operation.parts]))).toEqual({
      list_TodoListQuery: [{ label: 'Row_Comments', fragment: 'list_Comments_todo', path: ['todos', '*'] }],
      list_MappedQuery: [{ label: 'Mapped_Comments', fragment: 'list_Comments_todo', path: ['todos', '*'] }],
      list_TwoQuery: [
        { label: 'Two_Comments', fragment: 'list_Comments_todo', path: ['todo_ddac779b'] },
        { label: 'Two_Comments_2', fragment: 'list_Comments_todo', path: ['todo_ddac779b'] },
      ],
      list_OpenQuery: [{ label: 'Open_Comments', fragment: 'list_Comments_todo', path: ['todo_ddac779b'] }],
    });
    expect(result.code).toContain('$parts={[{ label: "Row_Comments", of: todo, has: ["comments_6b375b7f"] }]}');
    expect(result.code).toContain('$parts={[{ label: "Mapped_Comments", of: todos, path: ["*"], has: ["comments_6b375b7f"] }]}');
    expect(result.code).toContain('$parts={[{ label: "Two_Comments_2", of: todo, has: ["comments_6b375b7f"] }]}');
    expect(result.diagnostics).toEqual([]);
    // Each document is valid against the schema, @defer and its label rules included.
    const schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));
    for (const operation of result.operations) expect(validate(schema, parse(operation.document)).map(String)).toEqual([]);
  });

  it('a read inside <Later> in the parent\'s render is NOGQL1344; key fields and the way to what a site is given are not', () => {
    expect(diagnostics('reads')).toEqual(['NOGQL1344 17:8', 'NOGQL1344 18:21', 'NOGQL1345 29:40']);
    const [read] = transform('reads').diagnostics;
    expect(read!.message).toBe('"todo.comments" is read inside <Later> while Reads renders, before the part arrives: it is fetched with the first part, ' +
      'and <Later> does not wait for it. Read it in a component rendered inside <Later> and give that component the object ' +
      '(<CommentCount todo={todo} /> reading todo.comments), or read it outside <Later>.');
    // `todos.filter((todo) => todo.done).map(...)` inside <Later>: the rows, no read of the part.
    expect(documents('reads').reads_AuthorQuery).toContain('...reads_Comments_todo @defer(label: "Author_Comments")');
  });

  it('a part in a feed\'s rows is NOGQL1346, written there or in a fragment the rows render', () => {
    const result = transform('refused');
    expect(result.diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.line}:${diagnostic.column} ${diagnostic.recipe}`)).toEqual([
      'NOGQL1346 17:37 outside-later',
      'NOGQL1346 25:51 outside-later',
    ]);
    expect(result.diagnostics[0]!.message).toBe("A part that comes later in a feed's rows (startPages) is not built yet, so <Later> cannot defer <Comments>. " +
      "Today, render <Comments> outside <Later> (it comes with each page), or give the row's slow part a query of its own by id.");
    expect(result.code).toBeUndefined();
  });

  it('a part whose every field is read outside it too is NOGQL1345', () => {
    expect(diagnostics('covered')).toEqual(['NOGQL1345 11:61']);
  });

  it('print, --fields and why say which part a field arrives with; a field read outside <Later> too comes with the first', () => {
    const file = module('first');
    const operation = transform('first').operations[0]!;
    const fields = operationFields(compiler, operation, readIndex(compiler, fieldModules([operation])));
    expect(fields.annotated).toContain('text  # with the first part: also read at src/later/first.tsx:11');
    expect(Object.fromEntries(fields.rows.filter((row) => row.field !== '__typename').map((row) => [row.path, row.part ?? null]))).toEqual({
      todo_ddac779b: null,
      'todo_ddac779b.id': null,
      'todo_ddac779b.text': null,
      'todo_ddac779b.comments_eff763b6': 'First_Details',
      'todo_ddac779b.comments_eff763b6.body': 'First_Details',
      'todo_ddac779b.comments_eff763b6.id': 'First_Details',
    });
    const partOf = (line: number, column: number) => why(compiler, file, line, column)?.operations?.map((each) => each.part ?? null);
    // `todo.comments(...)` and `todo.text` in Details, `todo.text` in First.
    expect(partOf(4, 62)).toEqual([{ label: 'First_Details', first: false }]);
    expect(partOf(4, 31)).toEqual([{ label: 'First_Details', first: true }]);
    expect(partOf(11, 30)).toEqual([null]);
  });

  it('the snapshot says where a part starts; nogql diff says a field that moved into or out of one', () => {
    const operations = ['page', 'first'].flatMap((name) => transform(name).operations);
    const text = renderSnapshot(snapshotOf(compiler, operations));
    expect(text).toContain('    comments(first: 20) {  # list · later, in part TodoPage_Comments\n');
    expect(renderSnapshot(parseSnapshot(text))).toBe(text);
    // The same page before <Later>: every field with the first part.
    const before = parseSnapshot(text.replace(/ · later, in part \w+/g, ''));
    const base = { ref: 'main', commit: '0123456789', mergeBase: true };
    const later = diffSnapshots(before, parseSnapshot(text));
    expect(formatDiff(later, base)).toContain(
      'page_TodoPageQuery   src/later/page.tsx › TodoPage\n' +
      '  ~ comments(first: 20) now arrives later, in part TodoPage_Comments   in todo(id: $id)\n' +
      '      read at src/later/page.tsx › Comments\n');
    expect(diffJson(later, base).counts).toMatchObject({ later: 2, 'first-part': 0, field: 0, 'removed-field': 0 });
    const back = diffSnapshots(parseSnapshot(text), before);
    expect(formatDiff(back, base)).toContain('  ~ comments(first: 20) now comes with the first part (was later, in part TodoPage_Comments)   in todo(id: $id)\n');
    expect(diffJson(back, base).counts).toMatchObject({ later: 0, 'first-part': 2 });
    // A field that comes inside a part is said with it.
    const added = diffSnapshots(parseSnapshot(text.replace(/\n +#@ read at src\/later\/page\.tsx › Comments\n +body {2}# per item of comments\(first: 20\)/, '')), parseSnapshot(text));
    expect(formatDiff(added, base)).toContain('  + body   per item of comments(first: 20), later, in part TodoPage_Comments\n');
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('<Later> and the schema\'s @defer, on %s', (backend) => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'nogql-later-'));
    cpSync(join(root, 'tsconfig.json'), join(dir, 'tsconfig.json'));
    for (const file of ['jsx.d.ts', 'modules.d.ts', 'react.d.ts', 'runtime.d.ts', 'signals.d.ts']) cpSync(join(root, 'src', file), join(dir, 'src', file));
    cpSync(module('page'), join(dir, 'src', 'later', 'page.tsx'));
    writeFileSync(join(dir, 'schema.graphql'), readFileSync(join(root, 'schema.graphql'), 'utf8').replace(/^directive @defer.*\n/m, ''));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const compile = async (config: Partial<NogqlConfig>) => {
    const compiler = await Compiler.create(resolveConfig({ root: dir, schema: 'schema.graphql', backend, ...config }));
    try {
      compiler.writeSchemaModule();
      compiler.update();
      return compiler.transform(join(dir, 'src', 'later', 'page.tsx'))!;
    } finally {
      compiler.close();
    }
  };

  it("without @defer in the SDL, <Later> is NOGQL1347 and names later: 'defer'", async () => {
    const result = await compile({});
    expect(result.diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.line}:${diagnostic.column}`)).toEqual(['NOGQL1347 13:8']);
    expect(result.diagnostics[0]!.message).toContain("say so in the config: later: 'defer'");
    // The document has no @defer; the generated Later is a QueryBoundary the runtime need not have.
    expect(result.operations[0]!.document).not.toContain('@defer');
    expect(readFileSync(join(dir, 'src', 'graphql.ts'), 'utf8')).toContain('export const Later: typeof $QueryBoundary = $QueryBoundary;');
  }, 300_000);

  it("with later: 'defer', the directive counts as declared, the generated document validated with it", async () => {
    const result = await compile({ later: 'defer' });
    expect(result.diagnostics).toEqual([]);
    expect(result.operations[0]!.document).toContain('...page_Comments_todo @defer(label: "TodoPage_Comments")');
    expect(readFileSync(join(dir, 'src', 'graphql.ts'), 'utf8')).toContain('export const Later: typeof $Later = $Later;');
  }, 300_000);

  it("later is 'defer' or not set", () => {
    expect(() => resolveConfig({ root: dir, schema: 'schema.graphql', later: 'stream' as 'defer' })).toThrow(
      `nogql: "later" is "stream". The only setting is 'defer' (the server answers @defer although its SDL does not declare it): later: 'defer'.`);
  });
});
