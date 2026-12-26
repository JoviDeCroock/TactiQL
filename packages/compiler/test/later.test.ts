/**
 * `<Later>`: one response delivered in parts (fixtures/later). A fragment spread at a JSX site
 * inside the generated module's `<Later>` is `...F @defer(label: "<Function>_<Component>")`; the
 * operation's artifact has its parts and the compiled `<Later>` is handed `$parts`, the objects its
 * parts arrive on. Reads inside it in the parent's render (TACTIQL1344), a `<Later>` that defers
 * nothing (TACTIQL1345), parts step 1 does not build (TACTIQL1346) and a schema without `@defer`
 * (TACTIQL1347) are said.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { buildSchema, executeSync, parse, validate } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  Compiler,
  diffJson,
  diffSnapshots,
  fieldModules,
  formatDiff,
  manifestOf,
  operationFields,
  parseSnapshot,
  readIndex,
  renderSnapshot,
  resolveConfig,
  retryLine,
  snapshotOf,
  why,
  type BackendName,
  type TactiqlConfig,
} from '../src/index.ts';
import { guardData } from '../../runtime/src/guard.ts';
import { jsxToCalls } from './jsxCalls.ts';
import { asSent } from '../src/link/link-functions.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'later');
const module = (name: string) => join(root, 'src', 'later', `${name}.tsx`);
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

describe.each<BackendName>(['typescript', 'tsrs'])('<Later> on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
  }, compileLimit(2));
  afterAll(() => compiler.close());

  const transform = (name: string) => compiler.transform(module(name))!;
  const documents = (name: string) =>
    Object.fromEntries(transform(name).operations.map((operation) => [operation.name, flat(operation.document)]));
  const diagnostics = (name: string) =>
    transform(name).diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.line}:${diagnostic.column}`);

  it('spreads the fragment of a component inside <Later> with @defer, its label <Function>_<Component>', () => {
    const result = transform('page');
    expect(result.diagnostics).toEqual([]);
    expect(flat(result.operations[0]!.document)).toBe(
      'query page_TodoPageQuery($id: ID!) { todo_ddac779b: todo(id: $id) { __typename id text ...page_Comments_todo @defer(label: "page_TodoPage_Comments") } } ' +
        'fragment page_Comments_todo on Todo { __typename comments_eff763b6: comments(first: 20) { __typename body id } id }',
    );
    // The parts of the operation, and what <Later> is handed.
    expect(result.operations[0]!.parts).toEqual([
      { label: 'page_TodoPage_Comments', fragment: 'page_Comments_todo', path: ['todo_ddac779b'] },
    ]);
    expect(result.code).toContain(
      '"parts":[{"label":"page_TodoPage_Comments","fragment":"page_Comments_todo","path":["todo_ddac779b"]}]',
    );
    expect(result.code).toContain(
      '$parts={[{ label: "page_TodoPage_Comments", of: todo, has: [["comments_eff763b6","*","body"],["comments_eff763b6","*","id"]] }]}>',
    );
    // The label is in the document, so in the persisted id; the sent text is urql's.
    expect(result.operations[0]!.sent).toContain('...page_Comments_todo @defer(label: \n"page_TodoPage_Comments")');
  });

  it('a row with <Later> is one part per row; a list mapped inside <Later>; two sites; @include and @defer together', () => {
    expect(documents('list')).toEqual({
      list_TodoListQuery: expect.stringContaining(
        'fragment list_Row_todo on Todo { __typename id text ...list_Comments_todo @defer(label: "list_Row_Comments") }',
      ),
      list_MappedQuery: expect.stringContaining(
        'todos { __typename id ...list_Comments_todo @defer(label: "list_Mapped_Comments") }',
      ),
      list_TwoQuery: expect.stringContaining(
        'id text ...list_Comments_todo @defer(label: "list_Two_Comments") ...list_Comments_todo @defer(label: "list_Two_Comments_2") }',
      ),
      list_OpenQuery: expect.stringContaining(
        '...list_Comments_todo @include(if: $open) @defer(label: "list_Open_Comments")',
      ),
    });
    const result = transform('list');
    expect(Object.fromEntries(result.operations.map((operation) => [operation.name, operation.parts]))).toEqual({
      list_TodoListQuery: [{ label: 'list_Row_Comments', fragment: 'list_Comments_todo', path: ['todos', '*'] }],
      list_MappedQuery: [{ label: 'list_Mapped_Comments', fragment: 'list_Comments_todo', path: ['todos', '*'] }],
      list_TwoQuery: [
        { label: 'list_Two_Comments', fragment: 'list_Comments_todo', path: ['todo_ddac779b'] },
        { label: 'list_Two_Comments_2', fragment: 'list_Comments_todo', path: ['todo_ddac779b'] },
      ],
      list_OpenQuery: [{ label: 'list_Open_Comments', fragment: 'list_Comments_todo', path: ['todo_ddac779b'] }],
    });
    expect(result.code).toContain(
      '$parts={[{ label: "list_Row_Comments", of: todo, has: [["comments_6b375b7f","*","body"],["comments_6b375b7f","*","id"]] }]}',
    );
    expect(result.code).toContain(
      '$parts={[{ label: "list_Mapped_Comments", of: todos, path: ["*"], has: [["comments_6b375b7f","*","body"],["comments_6b375b7f","*","id"]] }]}',
    );
    expect(result.code).toContain(
      '$parts={[{ label: "list_Two_Comments_2", of: todo, has: [["comments_6b375b7f","*","body"],["comments_6b375b7f","*","id"]] }]}',
    );
    expect(result.diagnostics).toEqual([]);
    // Each document is valid against the schema, @defer and its label rules included.
    const schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));
    for (const operation of result.operations)
      expect(validate(schema, parse(operation.document)).map(String)).toEqual([]);
  });

  it("a read inside <Later> in the parent's render is TACTIQL1344; key fields and the way to what a site is given are not", () => {
    expect(diagnostics('reads')).toEqual(['TACTIQL1344 17:8', 'TACTIQL1344 18:21', 'TACTIQL1345 29:40']);
    const [read] = transform('reads').diagnostics;
    expect(read!.message).toBe(
      '"todo.comments" is read inside <Later> while Reads renders, before the part arrives: it is fetched with the first part, ' +
        'and <Later> does not wait for it. Read it in a component rendered inside <Later> and give that component the object ' +
        '(<CommentCount todo={todo} /> reading todo.comments), or read it outside <Later>.',
    );
    // `todos.filter((todo) => todo.done).map(...)` inside <Later>: the rows, no read of the part.
    expect(documents('reads').reads_AuthorQuery).toContain(
      '...reads_Comments_todo @defer(label: "reads_Author_Comments")',
    );
  });

  it("a part in a feed's rows: one part per row of every page, the same label in page one and later pages (step 2)", () => {
    const result = transform('feed');
    expect(result.diagnostics).toEqual([]);
    const byName = Object.fromEntries(
      result.operations.map((operation) => [operation.name.replace(/^feed_/, ''), operation]),
    );
    const rows = (...path: string[]) => [...path, 'edges', '*', 'node'];
    // A root feed: each page's request is the same document, the @defer in it; the row's object is `of`.
    expect(byName.Feed_feedPagesQuery!.parts).toEqual([
      { label: 'feed_Feed_Comments', fragment: 'feed_Comments_todo', path: rows('todoPages_2e050dfb') },
    ]);
    expect(flat(byName.Feed_feedPagesQuery!.document)).toContain(
      'node { __typename id ...feed_Comments_todo @defer(label: "feed_Feed_Comments") }',
    );
    // A row component with a part: the fragment the rows spread defers it.
    expect(byName.FeedRows_feedPagesQuery!.parts).toEqual([
      { label: 'feed_Row_Comments', fragment: 'feed_Comments_todo', path: rows('todoPages_2e050dfb') },
    ]);
    // A feed whose page one comes with the viewer's query: one site, one label, in the parent's document and the pages operation's.
    expect(byName.NestedQuery!.parts).toEqual([
      { label: 'feed_Nested_Comments', fragment: 'feed_Comments_todo', path: rows('viewer', 'todoPages_3d09cbcb') },
    ]);
    expect(byName.Nested_feedPagesQuery!.parts).toEqual(byName.NestedQuery!.parts);
    const code = result.code!;
    expect(code).toContain(
      '$parts={[{ label: "feed_Feed_Comments", of: edge.node, has: [["comments_eff763b6","*","body"],["comments_eff763b6","*","id"]] }]}',
    );
    expect(code).toContain(
      '$parts={[{ label: "feed_Row_Comments", of: todo, has: [["comments_eff763b6","*","body"],["comments_eff763b6","*","id"]] }]}',
    );
  });

  it("a part of a mutation's or a subscription's result is TACTIQL1346, saying it comes whole", () => {
    const result = transform('whole');
    expect(
      result.diagnostics.map(
        (diagnostic) => `${diagnostic.code} ${diagnostic.line}:${diagnostic.column} ${diagnostic.recipe}`,
      ),
    ).toEqual(['TACTIQL1346 10:45 outside-later', 'TACTIQL1346 16:36 outside-later']);
    expect(result.diagnostics[0]!.message).toBe(
      "<Later> cannot defer <Comments> in a subscription's result: each event of a subscription comes whole, so nothing could " +
        'show a part of it earlier. Render <Comments> outside <Later> (it comes with the result), or start a query for its slow part where it is shown (startQuery(todo) in it).',
    );
    expect(result.diagnostics[1]!.message).toContain(
      "in a mutation's result: a mutation's result is awaited whole (await mutation.addTodo(...) resolves once, with all of it)",
    );
    for (const operation of result.operations) expect(operation.document).not.toContain('@defer');
  });

  it('a tag bound by a value inside <Later> is a part for each component it may be, named after it (AN: a false TACTIQL1345)', () => {
    const result = transform('tagParam');
    expect(result.diagnostics).toEqual([]);
    const parts = (name: string) =>
      result.operations.find((operation) => operation.name === `tagParam_${name}Query`)!.parts;
    // `const Read = open ? Comments : Done`, `const Read = byKind[kind]`: both components are parts, none read with the first.
    for (const name of ['EitherTag', 'PickedTag']) {
      expect(parts(name)).toEqual([
        { label: `tagParam_${name}_Comments`, fragment: 'tagParam_Comments_todo', path: ['todo_ddac779b'] },
        { label: `tagParam_${name}_Done`, fragment: 'tagParam_Done_todo', path: ['todo_ddac779b'] },
      ]);
      expect(documents('tagParam')[`tagParam_${name}Query`]).toContain(
        'todo_ddac779b: todo(id: $id) { __typename id text ...tagParam_Comments_todo @defer',
      );
    }
    expect(result.code).toContain(
      '<Later pending="…" $parts={[{ label: "tagParam_EitherTag_Comments", of: todo, has: [["comments_eff763b6","*","body"],["comments_eff763b6","*","id"]] }, { label: "tagParam_EitherTag_Done", of: todo, has: [["done"]] }]}><Read todo={todo} /></Later>',
    );
    // A parameter (`readers.map((Read) => ...)`): each component it is followed to, by its name, not the parameter's.
    expect(parts('EachReader')).toEqual([
      { label: 'tagParam_EachReader_Comments', fragment: 'tagParam_Comments_todo', path: ['todo_ddac779b'] },
      { label: 'tagParam_EachReader_Done', fragment: 'tagParam_Done_todo', path: ['todo_ddac779b'] },
    ]);
  });

  it('<Later> around a tag the compiler cannot tell the component of says so in TACTIQL1345', () => {
    const result = transform('tagUnknown');
    expect(result.diagnostics.map((each) => `${each.code} ${each.line}:${each.column}`)).toEqual([
      'TACTIQL1007 7:90',
      'TACTIQL1345 7:60',
    ]);
    expect(result.diagnostics[1]!.message).toContain(
      '<Later> defers nothing: the compiler could not tell which component <Read> inside it is (the error at <Read> says why)',
    );
    expect(result.diagnostics[1]!.message).not.toContain('no component inside it is given data');
  });

  it('lazy() never makes a part; <Later> around a lazy component makes its fields one, as for one imported', () => {
    const result = transform('lazyPart');
    expect(result.diagnostics).toEqual([]);
    const byName = Object.fromEntries(result.operations.map((operation) => [operation.name, operation]));
    expect(byName.lazyPart_LazyAloneQuery!.parts).toBeUndefined();
    expect(flat(byName.lazyPart_LazyAloneQuery!.document)).toContain('text ...lazyComments_Comments_todo } }');
    expect(byName.lazyPart_LazyLaterQuery!.parts).toEqual([
      { label: 'lazyPart_LazyLater_Comments', fragment: 'lazyComments_Comments_todo', path: ['todo_ddac779b'] },
    ]);
    expect(flat(byName.lazyPart_LazyLaterQuery!.document)).toContain(
      '...lazyComments_Comments_todo @defer(label: "lazyPart_LazyLater_Comments")',
    );
  });

  it('the compiled document is the text urql sends, the same on both backends: a line break before the label, a string value', () => {
    // `asSent` (link.ts): urql's sanitizeDocument ends the text before every string value with a line break, as in
    // `todo(id: \n"1")`; the artifact holds that text, so the persisted id is of what goes on the wire (persisted-wire.test.ts).
    const result = transform('tagParam');
    const operation = result.operations.find((each) => each.name === 'tagParam_EitherTagQuery')!;
    expect(operation.document).toContain('...tagParam_Comments_todo @defer(label: "tagParam_EitherTag_Comments")\n');
    const artifact = JSON.parse(
      /const \$tactiql_tagParam_EitherTagQuery = (\{.*?\});(?:const|\s*import)/.exec(result.code!)![1]!,
    ) as { document: string };
    expect(artifact.document).toBe(asSent(operation.document));
    expect(artifact.document).toContain('...tagParam_Comments_todo @defer(label: \n"tagParam_EitherTag_Comments")\n');
  });

  it('labels: the function after its module, as fragment names; two modules with one function name give a document two labels', () => {
    const result = transform('bothRows');
    expect(result.diagnostics).toEqual([]);
    expect(result.operations[0]!.parts).toEqual([
      { label: 'rowsA_Row_Comments', fragment: 'rowsA_Comments_todo', path: ['todos', '*'] },
      { label: 'rowsB_Row_Comments', fragment: 'rowsB_Comments_todo', path: ['todos', '*'] },
    ]);
    // Each module's compiled <Later> has its own.
    expect(transform('rowsA').code).toContain(
      '$parts={[{ label: "rowsA_Row_Comments", of: todo, has: [["comments_6b375b7f","*","body"],["comments_6b375b7f","*","id"]] }]}',
    );
    // A module named after its function keeps the short label (the guide: src/TodoPage.tsx, TodoPage_Comments).
    expect(documents('page').page_TodoPageQuery).toContain('@defer(label: "page_TodoPage_Comments")');
  });

  it('a part whose every field is read outside it too is TACTIQL1345', () => {
    expect(diagnostics('covered')).toEqual(['TACTIQL1345 11:61']);
  });

  it('a part the first part has all of is no @defer spread; TACTIQL1345 only for a <Later> that defers nothing, saying where its fields come from (QA12 #6, #7)', () => {
    const result = transform('firstPart');
    expect(result.diagnostics.map((each) => `${each.code} ${each.line}:${each.column}`)).toEqual([
      'TACTIQL1345 29:25',
      'TACTIQL1345 35:49',
    ]);
    // Key reads only id, which the compiler selects with every object: not "also read outside <Later>".
    expect(result.diagnostics[0]!.message).toBe(
      '<Later> defers nothing in firstPart_OnlyKeyQuery: everything firstPart_Key_todo selects comes with the first part ' +
        '(id is a key field, which the compiler selects with every object). Read the slow fields only inside <Later>, or render the component without <Later>.',
    );
    // Header reads what Title reads: the message names it, and not the key the compiler adds.
    expect(result.diagnostics[1]!.message).toContain(
      'everything firstPart_Title_todo selects comes with the first part (text is also read outside <Later>, by firstPart_Header_todo).',
    );
    const operation = (name: string) => result.operations.find((each) => each.name === `firstPart_${name}Query`)!;
    // Title is read outside too: spread once, in the first part; Done is the part, so the <Later> defers something and says nothing.
    expect(flat(operation('AlreadyRead').document)).toBe(
      'query firstPart_AlreadyReadQuery { todo_58c353e4: todo(id: "1") { __typename id ' +
        '...firstPart_Done_todo @defer(label: "firstPart_AlreadyRead_Done") ...firstPart_Title_todo } } ' +
        'fragment firstPart_Done_todo on Todo { __typename done id } fragment firstPart_Title_todo on Todo { __typename id text }',
    );
    expect(operation('AlreadyRead').parts).toEqual([
      { label: 'firstPart_AlreadyRead_Done', fragment: 'firstPart_Done_todo', path: ['todo_58c353e4'] },
    ]);
    // No part at all: a payload for __typename and id would cost a round of the stream for nothing.
    expect(flat(operation('OnlyKey').document)).not.toContain('@defer');
    expect(flat(operation('OnlyKey').document)).toContain('...firstPart_Key_todo }');
    expect(operation('OnlyKey').parts).toBeUndefined();
    expect(flat(operation('ReadByHeader').document)).toContain('...firstPart_Header_todo ...firstPart_Title_todo }');
    // A <Later> in a <Later>, and one imported under another name: a part each.
    expect(operation('Nested').parts?.map((part) => part.label)).toEqual([
      'firstPart_Nested_Done',
      'firstPart_Nested_Title',
    ]);
    expect(operation('Aliased').parts?.map((part) => part.label)).toEqual(['firstPart_Aliased_Title']);
    const schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));
    for (const each of result.operations) expect(validate(schema, parse(each.document)).map(String)).toEqual([]);
  });

  it('a component read outside <Later> too changes nothing when it leaves <Later>; one that moves into <Later> is one change (QA12 #6)', () => {
    const source = readFileSync(module('firstPart'), 'utf8');
    const snapshot = (code: string, operation: string) => {
      const linked = compiler.transform(module('firstPart'), code)!.operations.filter(({ name }) => name === operation);
      return parseSnapshot(renderSnapshot(snapshotOf(compiler, linked)));
    };
    try {
      const without = source.replace(
        '<Later><Title todo={todo} /><Done todo={todo} /></Later>',
        '<Later><Done todo={todo} /></Later>',
      );
      expect(without).not.toBe(source);
      const repeated = 'firstPart_AlreadyReadQuery';
      expect(
        diffSnapshots(snapshot(without, repeated), snapshot(source, repeated)).operations.flatMap(
          ({ changes }) => changes,
        ),
      ).toEqual([]);
      const eager = source.replace('<Deferred><Title todo={todo} /></Deferred>', '<Title todo={todo} />');
      const before = snapshot(eager, 'firstPart_AliasedQuery');
      const after = snapshot(source, 'firstPart_AliasedQuery');
      expect(diffSnapshots(before, after).operations[0]?.changes.map(({ kind }) => kind)).toEqual(['later']);
      expect(diffSnapshots(after, before).operations[0]?.changes.map(({ kind }) => kind)).toEqual(['first-part']);
    } finally {
      compiler.transform(module('firstPart'), source);
    }
  });

  it('a field read outside <Later> only under another condition does not cover the part (QA10 #1)', () => {
    // `open ? <Later><Title /></Later> : <Title />`: `text` under $not_open outside, under $open in the part.
    expect(diagnostics('chosen')).toEqual(['TACTIQL1345 16:88']);
    const operation = transform('chosen').operations.find((each) => each.name === 'chosen_ChosenQuery')!;
    expect(flat(operation.document)).toContain(
      '...chosen_Title_todo @include(if: $not_open) ...chosen_Title_todo @include(if: $open) @defer(label: "chosen_Chosen_Title")',
    );
    const fields = operationFields(compiler, operation, readIndex(compiler, fieldModules([operation])));
    expect(fields.annotated).not.toContain('with the first part');
    expect(fields.rows.find((row) => row.path === 'todo_58c353e4.text')!.parts).toEqual(['chosen_Chosen_Title']);
    // `{open && <Title />}{open && <Later><Title /></Later>}`: whenever the part is there, so is `text` (TACTIQL1345 above).
    const same = transform('chosen').operations.find((each) => each.name === 'chosen_SameConditionQuery')!;
    const sameFields = operationFields(compiler, same, readIndex(compiler, fieldModules([same])));
    expect(sameFields.rows.find((row) => row.path === 'todo_58c353e4.text')!.parts).toBeUndefined();
    const partOf = (line: number, column: number) =>
      why(compiler, module('chosen'), line, column)?.operations?.map((each) => each.part ?? null);
    // `todo.text` in Title: in Chosen's part (not with the first), in SameCondition's part (with the first).
    expect(partOf(4, 21)).toEqual(
      expect.arrayContaining([
        { label: 'chosen_Chosen_Title', first: false },
        { label: 'chosen_SameCondition_Title', first: true },
      ]),
    );
  });

  it('a part on a union or an interface has the keys of each member it selects outside it (QA10 #2)', () => {
    const result = transform('union');
    expect(result.diagnostics).toEqual([]);
    const [union, member] = result.operations.map((operation) => flat(operation.document));
    expect(union).toContain(
      'result { __typename ... on Todo { __typename id } ... on User { __typename id } ...union_Result_item @defer(label: "union_Union_Result") }',
    );
    // A member's fragment spread on the union: the key of every member comes first, the one it reads and the others.
    expect(member).toContain(
      'result { __typename ... on Todo { __typename id } ... on User { __typename id } ...union_TodoText_todo @defer(label: "union_Member_TodoText") }',
    );
    const schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));
    for (const operation of result.operations)
      expect(validate(schema, parse(operation.document)).map(String)).toEqual([]);
  });

  it('has is [] when a field of the part has no path that tells it came: under @include, keyed by a variable, in a guarded spread (QA10 #3)', () => {
    const result = transform('guarded');
    expect(result.diagnostics).toEqual([]);
    expect(flat(result.operations[0]!.document)).toContain('done @include(if: $open)');
    expect(result.code).toContain('$parts={[{ label: "guarded_Guarded_Done", of: todo, has: [] }]}');
    expect(result.code).toContain('$parts={[{ label: "guarded_GuardedChild_Parts", of: todo, has: [] }]}');
  });

  it('one <Later> site reached by two objects, or a list, is one label in the document: no TACTIQL2001 (QA10 #6)', () => {
    const result = transform('shared');
    expect(result.diagnostics).toEqual([]);
    const shared = result.operations.find((each) => each.name === 'shared_SharedThreeQuery')!;
    expect(shared.parts).toEqual([
      { label: 'shared_SlowRow_Comments', fragment: 'shared_Comments_todo', path: ['todo_58c353e4'] },
      { label: 'shared_SlowRow_Comments', fragment: 'shared_Comments_todo', path: ['todo_6eb47651'] },
      { label: 'shared_SlowRow_Comments', fragment: 'shared_Comments_todo', path: ['todos', '*'] },
    ]);
    expect(flat(shared.document).match(/@defer/g)).toHaveLength(1);
    expect(result.code).toContain(
      '$parts={[{ label: "shared_SlowRow_Comments", of: todo, has: [["comments_253c1bf9","*","body"],["comments_253c1bf9","*","id"]] }]}',
    );
    // tactiql diff takes the label's three retry lines (two by a todo, one in each item) as one list:
    // the snapshot against itself is no change, and one place asked another way is one.
    const text = renderSnapshot(snapshotOf(compiler, [shared]));
    expect(diffSnapshots(parseSnapshot(text), parseSnapshot(text)).operations).toEqual([]);
    const inList =
      '# <Later> shared_SlowRow_Comments: a retry asks the whole query: the part is in each item of todos\n';
    expect(text).toContain(inList);
    const moved = text.replace(
      inList,
      '# <Later> shared_SlowRow_Comments: a retry asks the whole query: the part cannot be asked alone\n',
    );
    expect(
      diffSnapshots(parseSnapshot(text), parseSnapshot(moved)).operations.flatMap(({ changes }) => changes),
    ).toEqual([
      {
        kind: 'retry',
        retries: ['<Later> shared_SlowRow_Comments: a retry asks the whole query: the part cannot be asked alone'],
        before: '<Later> shared_SlowRow_Comments: a retry asks the whole query: the part is in each item of todos',
      },
    ]);
  });

  it('what pending and fallback render comes with the first part; a pending inside another <Later> with its part (QA10 #7)', () => {
    const result = transform('pending');
    expect(result.diagnostics).toEqual([]);
    const documents = Object.fromEntries(
      result.operations.map((operation) => [operation.name, flat(operation.document)]),
    );
    expect(documents.pending_PendingQuery).toContain(
      '...pending_Comments_todo @defer(label: "pending_Pending_Comments") ...pending_Title_todo }',
    );
    expect(documents.pending_FallbackQuery).toContain(
      '...pending_Comments_todo @defer(label: "pending_Fallback_Comments") ...pending_Title_todo }',
    );
    expect(documents.pending_NestedQuery).toContain(
      '...pending_Comments_todo @defer(label: "pending_Nested_Comments") ...pending_Title_todo @defer(label: "pending_Nested_Title")',
    );
    expect(result.code).toContain(
      '<Later pending={<Title todo={todo} />} $parts={[{ label: "pending_Pending_Comments", of: todo, has: [["comments_253c1bf9","*","body"],["comments_253c1bf9","*","id"]] }]}>',
    );
    expect(result.code).toContain(
      '<Later pending="outer" $parts={[{ label: "pending_Nested_Title", of: todo, has: [["text"]] }]}>',
    );
  });

  it('print, --fields and why say which part a field arrives with; a field read outside <Later> too comes with the first', () => {
    const file = module('first');
    const operation = transform('first').operations[0]!;
    const fields = operationFields(compiler, operation, readIndex(compiler, fieldModules([operation])));
    expect(fields.annotated).toContain('text  # with the first part: also read at src/later/first.tsx:11');
    expect(
      Object.fromEntries(
        fields.rows.filter((row) => row.field !== '__typename').map((row) => [row.path, row.parts ?? null]),
      ),
    ).toEqual({
      todo_ddac779b: null,
      'todo_ddac779b.id': null,
      'todo_ddac779b.text': null,
      'todo_ddac779b.comments_eff763b6': ['first_First_Details'],
      'todo_ddac779b.comments_eff763b6.body': ['first_First_Details'],
      'todo_ddac779b.comments_eff763b6.id': ['first_First_Details'],
    });
    const partOf = (line: number, column: number) =>
      why(compiler, file, line, column)?.operations?.map((each) => each.part ?? null);
    // `todo.comments(...)` and `todo.text` in Details, `todo.text` in First.
    expect(partOf(4, 62)).toEqual([{ label: 'first_First_Details', first: false }]);
    expect(partOf(4, 31)).toEqual([{ label: 'first_First_Details', first: true }]);
    expect(partOf(11, 30)).toEqual([null]);
  });

  it('a field two parts select names both, in --fields and the snapshot: it arrives with the first of them that comes', () => {
    const operation = transform('list').operations.find((each) => each.name === 'list_TwoQuery')!;
    const fields = operationFields(compiler, operation, readIndex(compiler, fieldModules([operation])));
    expect(fields.rows.find((row) => row.path === 'todo_ddac779b.comments_6b375b7f')!.parts).toEqual([
      'list_Two_Comments',
      'list_Two_Comments_2',
    ]);
    const text = renderSnapshot(snapshotOf(compiler, [operation]));
    expect(text).toContain(
      '    comments(first: 5) {  # list · up to 5 · later, in part list_Two_Comments or list_Two_Comments_2\n',
    );
    const before = parseSnapshot(text.replace(/ · later, in part [\w ]+\n/, '\n'));
    expect(
      formatDiff(diffSnapshots(before, parseSnapshot(text)), { ref: 'main', commit: '0123456789', mergeBase: true }),
    ).toContain(
      '  ~ comments(first: 5) now arrives later, in part list_Two_Comments or list_Two_Comments_2   in todo(id: $id)\n',
    );
  });

  it('the snapshot says where a part starts; tactiql diff says a field that moved into or out of one', () => {
    const operations = ['page', 'first'].flatMap((name) => transform(name).operations);
    const text = renderSnapshot(snapshotOf(compiler, operations));
    expect(text).toContain('    comments(first: 20) {  # list · up to 20 · later, in part page_TodoPage_Comments\n');
    expect(renderSnapshot(parseSnapshot(text))).toBe(text);
    // The same page before <Later>: every field with the first part.
    const before = parseSnapshot(text.replace(/ · later, in part \w+/g, ''));
    const base = { ref: 'main', commit: '0123456789', mergeBase: true };
    const later = diffSnapshots(before, parseSnapshot(text));
    expect(formatDiff(later, base)).toContain(
      'page_TodoPageQuery   src/later/page.tsx › TodoPage\n' +
        '  ~ comments(first: 20) now arrives later, in part page_TodoPage_Comments   in todo(id: $id)\n' +
        '      read at src/later/page.tsx › Comments\n',
    );
    expect(diffJson(later, base).counts).toMatchObject({ later: 2, 'first-part': 0, field: 0, 'removed-field': 0 });
    const back = diffSnapshots(parseSnapshot(text), before);
    expect(formatDiff(back, base)).toContain(
      '  ~ comments(first: 20) now comes with the first part (was later, in part page_TodoPage_Comments)   in todo(id: $id)\n',
    );
    expect(diffJson(back, base).counts).toMatchObject({ later: 0, 'first-part': 2 });
    // A field that comes inside a part is said with it.
    const added = diffSnapshots(
      parseSnapshot(
        text.replace(
          /\n +#@ read at src\/later\/page\.tsx › Comments\n +body {2}# per item of comments\(first: 20\)/,
          '',
        ),
      ),
      parseSnapshot(text),
    );
    expect(formatDiff(added, base)).toContain(
      '  + body   per item of comments(first: 20), later, in part page_TodoPage_Comments\n',
    );
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])("a <Later>'s retry of one part, on %s", (backend) => {
  let compiler: Compiler;
  let plain: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, refetch: { Todo: 'todo' } }),
    );
    plain = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
  }, compileLimit(2));
  afterAll(() => {
    compiler.close();
    plain.close();
  });
  const schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));

  it("with the config's refetch field for its type, the part alone by its object's key: an operation of its own, persisted with the query", () => {
    const result = compiler.transform(module('page'))!;
    const [operation] = result.operations;
    const way = operation!.retries![0]!;
    const retry = way.retry!;
    expect(way.label).toBe('page_TodoPage_Comments');
    expect(retry).toMatchObject({
      name: 'page_TodoPage_Comments_retry',
      by: 'todo',
      keys: { key_id: 'id' },
      arguments: ['id'],
      variables: [],
    });
    // The part's spread keeps its @defer: a part that fails again does not null its object.
    expect(flat(retry.document)).toBe(
      'query page_TodoPage_Comments_retry($key_id: ID!) { todo(id: $key_id) { __typename ... on Todo { id } ...page_Comments_todo @defer(label: "page_TodoPage_Comments") } } ' +
        'fragment page_Comments_todo on Todo { __typename comments_eff763b6: comments(first: 20) { __typename body id } id }',
    );
    expect(validate(schema, parse(retry.document))).toEqual([]);
    // Persisted as the query is: urql's text, its id the hash of it, in the manifest beside the query's.
    expect(retry.sent).toBe(asSent(retry.document));
    expect(retry.id).toBe(createHash('sha256').update(retry.sent).digest('hex'));
    const manifest = manifestOf(result.operations);
    expect(manifest[retry.id]).toBe(retry.sent);
    expect(manifest[operation!.id]).toBe(operation!.persistedDocument);
    // What the runtime is handed: the part's retry.
    expect(result.code).toContain('"retry":{"name":"page_TodoPage_Comments_retry","id":"' + retry.id + '"');
    expect(retryLine(way)).toBe(
      `<Later> page_TodoPage_Comments: a retry asks the part alone, by todo(id:): page_TodoPage_Comments_retry · id ${retry.id.slice(0, 12)}`,
    );
    // The query's own document and parts are as without the setting.
    expect(operation!.document).toBe(plain.transform(module('page'))!.operations[0]!.document);
  });

  it('a part in each item of a list, or without the setting: the retry asks the whole query, and says why', () => {
    const list = compiler
      .transform(module('list'))!
      .operations.find((operation) => operation.name === 'list_TodoListQuery')!;
    expect(list.retries!.map(retryLine)).toEqual([
      '<Later> list_Row_Comments: a retry asks the whole query: the part is in each item of todos',
    ]);
    const page = plain.transform(module('page'))!.operations[0]!;
    expect(page.retries!.map(retryLine)).toEqual([
      "<Later> page_TodoPage_Comments: a retry asks the whole query: Todo cannot be asked by its key: `refetch: { Todo: 'todo' }` in the config would let a retry ask the part alone",
    ]);
    // Nothing of it in the artifact, nor in the manifest.
    expect(plain.transform(module('page'))!.code).not.toContain('"retry"');
  });

  it("a part on the query root: its fragment, with the query's variables it reads", () => {
    const source = readFileSync(module('page'), 'utf8');
    const code = `import { Later, startQuery, type Query } from '../graphql';

function Viewer({ query }: { query: Query }) {
  return <p>{query.viewer.name}</p>;
}

export function Root({ id }: { id: string }) {
  const query = startQuery();
  return <article>{query.todo({ id })?.text}<Later pending="…"><Viewer query={query} /></Later></article>;
}
`;
    try {
      const result = compiler.transform(module('page'), code)!;
      expect(result.diagnostics).toEqual([]);
      const way = result.operations[0]!.retries![0]!;
      expect(retryLine(way)).toMatch(
        /^<Later> page_Root_Viewer: a retry asks the part alone, on the query root: page_Root_Viewer_retry · id /,
      );
      expect(flat(way.retry!.document)).toBe(
        'query page_Root_Viewer_retry { ...page_Viewer_query @defer(label: "page_Root_Viewer") } fragment page_Viewer_query on Query { __typename viewer { __typename id name } }',
      );
      expect(validate(schema, parse(way.retry!.document))).toEqual([]);
    } finally {
      compiler.transform(module('page'), source);
    }
  });

  it("the snapshot says what each part's retry asks; tactiql diff says a change once, under its query", () => {
    const operations = compiler.transform(module('page'))!.operations;
    const text = renderSnapshot(snapshotOf(compiler, operations));
    const [line] = operations[0]!.retries!.map(retryLine);
    expect(text).toContain(`\n# ${line}\n`);
    expect(renderSnapshot(parseSnapshot(text))).toBe(text);
    const base = { ref: 'main', commit: '0123456789', mergeBase: true };
    // The setting added: the part is asked alone now.
    const before = parseSnapshot(renderSnapshot(snapshotOf(plain, plain.transform(module('page'))!.operations)));
    const alone = diffSnapshots(before, parseSnapshot(text));
    expect(alone.operations.map(({ name, changes }) => [name, changes.map(({ kind }) => kind)])).toEqual([
      ['page_TodoPageQuery', ['retry']],
    ]);
    expect(formatDiff(alone, base)).toContain(
      `  ~ ${line} (was: a retry asks the whole query: Todo cannot be asked by its key: `,
    );
    expect(diffJson(alone, base).counts).toMatchObject({ retry: 1, 'new-operation': 0 });
    // A new query: its retry operation is said on its line, not as a request of its own.
    const added = diffSnapshots({ ...before, operations: [] }, parseSnapshot(text));
    expect(added.operations.map(({ name }) => name)).toEqual(['page_TodoPageQuery']);
    expect(formatDiff(added, base)).toContain(
      `  new request: todo(id: $id) { comments(first: 20) { body id } id text }; ${line}\n`,
    );
    // A part whose retry asks the whole query, coming or going, sends nothing new: no retry change.
    expect(
      diffSnapshots(parseSnapshot(text.replace(`# ${line}\n`, '')), parseSnapshot(text)).operations.flatMap(
        ({ changes }) => changes.map(({ kind }) => kind),
      ),
    ).toEqual(['retry']);
    expect(
      diffSnapshots(
        parseSnapshot(
          renderSnapshot(snapshotOf(plain, plain.transform(module('page'))!.operations)).replace(/# <Later>.*\n/, ''),
        ),
        before,
      ).operations.flatMap(({ changes }) => changes),
    ).toEqual([]);
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])("<Later> and the schema's @defer, on %s", (backend) => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'tactiql-later-'));
    cpSync(join(root, 'tsconfig.json'), join(dir, 'tsconfig.json'));
    for (const file of ['jsx.d.ts', 'modules.d.ts', 'react.d.ts', 'runtime.d.ts', 'signals.d.ts'])
      cpSync(join(root, 'src', file), join(dir, 'src', file));
    cpSync(module('page'), join(dir, 'src', 'later', 'page.tsx'));
    writeFileSync(
      join(dir, 'schema.graphql'),
      readFileSync(join(root, 'schema.graphql'), 'utf8').replace(/^directive @defer.*\n/m, ''),
    );
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const compile = async (config: Partial<TactiqlConfig>) => {
    const compiler = await Compiler.create(resolveConfig({ root: dir, schema: 'schema.graphql', backend, ...config }));
    try {
      return compiler.transform(join(dir, 'src', 'later', 'page.tsx'))!;
    } finally {
      compiler.close();
    }
  };

  it(
    "without @defer in the SDL, <Later> is TACTIQL1347 and names later: 'defer'",
    async () => {
      const result = await compile({});
      expect(
        result.diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.line}:${diagnostic.column}`),
      ).toEqual(['TACTIQL1347 13:8']);
      expect(result.diagnostics[0]!.message).toContain("say so in the config: later: 'defer'");
      // The document has no @defer; the generated Later is a QueryBoundary the runtime need not have.
      expect(result.operations[0]!.document).not.toContain('@defer');
      expect(readFileSync(join(dir, 'src', 'graphql.ts'), 'utf8')).toContain(
        'export const Later: typeof $QueryBoundary = $QueryBoundary;',
      );
    },
    compileLimit(1),
  );

  it(
    "with later: 'defer', the directive counts as declared, the generated document validated with it",
    async () => {
      const result = await compile({ later: 'defer' });
      expect(result.diagnostics).toEqual([]);
      expect(result.operations[0]!.document).toContain('...page_Comments_todo @defer(label: "page_TodoPage_Comments")');
      expect(readFileSync(join(dir, 'src', 'graphql.ts'), 'utf8')).toContain(
        'export const Later: typeof $Later = $Later;',
      );
    },
    compileLimit(1),
  );

  it(
    'one label for two parts of a document is TACTIQL2001 at each <Later> site; two modules of one name take their directories',
    async () => {
      const module = (fn: string, component: string) =>
        "import { Later, type Todo } from '../graphql';\n" +
        `function ${component}({ todo }: { todo: Todo }) {\n  return <p>{todo.comments({ first: 5 }).length}</p>;\n}\n` +
        `export function ${fn}({ todo }: { todo: Todo }) {\n  return <li><Later pending="…"><${component} todo={todo} /></Later></li>;\n}\n`;
      const files = {
        // rows › X › <Row_Comments> and rows_X › Row › <Comments>: both rows_X_Row_Comments, their fragments named apart.
        'later/rows.tsx': module('X', 'Row_Comments'),
        'later/rows_X.tsx': module('Row', 'Comments'),
        'later/twoLabels.tsx':
          "import { startQuery } from '../graphql';\nimport { X } from './rows';\nimport { Row } from './rows_X';\n" +
          'export function TwoLabels() {\n  const todo = startQuery().todo({ id: "1" });\n  if (!todo) return null;\n  return <ul><X todo={todo} /><Row todo={todo} /></ul>;\n}\n',
        // Two modules of one name, deeper than later/rows.tsx: each takes its directories (a_x_rows, b_x_rows), and
        // later/rows.tsx, nearer the root, keeps its name.
        'a/x/rows.tsx': module('Row', 'Comments').replaceAll("'../graphql'", "'../../graphql'"),
        'b/x/rows.tsx': module('Row', 'Comments').replaceAll("'../graphql'", "'../../graphql'"),
        'later/twoNamed.tsx':
          "import { startQuery } from '../graphql';\nimport { Row as A } from '../a/x/rows';\nimport { Row as B } from '../b/x/rows';\n" +
          'export function TwoNamed() {\n  const todo = startQuery().todo({ id: "1" });\n  if (!todo) return null;\n  return <ul><A todo={todo} /><B todo={todo} /></ul>;\n}\n',
      };
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, 'src', name)), { recursive: true });
        writeFileSync(join(dir, 'src', name), text);
      }
      const compiler = await Compiler.create(
        resolveConfig({ root: dir, schema: 'schema.graphql', backend, later: 'defer' }),
      );
      try {
        const said = (name: string) =>
          compiler
            .transform(join(dir, 'src', 'later', name))!
            .diagnostics.map(
              (diagnostic) =>
                `${diagnostic.code} ${relative(dir, diagnostic.file)}:${diagnostic.line} ${diagnostic.message}`,
            );
        expect(said('twoLabels.tsx')).toEqual([
          'TACTIQL2001 src/later/rows.tsx:6 The part "rows_X_Row_Comments" of twoLabels_TwoLabelsQuery is also deferred by src/later/rows_X.tsx: ' +
            "a response's parts are told apart by their labels. The label is the function and component inside <Later>, after the module as " +
            'fragment names have it: rename one of the functions or modules.',
          expect.stringMatching(
            /^TACTIQL2001 src\/later\/rows_X\.tsx:6 The part "rows_X_Row_Comments" of twoLabels_TwoLabelsQuery is also deferred by src\/later\/rows\.tsx: /,
          ),
        ]);
        // Their fragments' names are told apart by the modules' directories: no collision.
        expect(said('twoNamed.tsx')).toEqual([]);
        expect(
          compiler
            .transform(join(dir, 'src', 'later', 'twoNamed.tsx'))!
            .code!.match(/fragment \w+_Row_todo/g)
            ?.sort(),
        ).toEqual(['fragment a_x_rows_Row_todo', 'fragment b_x_rows_Row_todo']);
      } finally {
        compiler.close();
        for (const name of Object.keys(files)) rmSync(join(dir, 'src', name), { force: true });
      }
    },
    compileLimit(1),
  );

  it("later is 'defer' or not set", () => {
    expect(() => resolveConfig({ root: dir, schema: 'schema.graphql', later: 'stream' as 'defer' })).toThrow(
      `tactiql: "later" is "stream". The only setting is 'defer' (the server answers @defer although its SDL does not declare it): later: 'defer'.`,
    );
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('<Later> in a signals component, on %s', (backend) => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'tactiql-later-live-'));
    cpSync(join(dirname(root), 'live'), dir, { recursive: true });
    // The runtime the generated module imports Later from, as the real one exports it.
    const runtime = join(dir, 'src', 'runtime.d.ts');
    writeFileSync(
      runtime,
      readFileSync(runtime, 'utf8').replace(
        /^(\s*)export const QueryBoundary: unknown;$/m,
        '$&\n$1export const Later: unknown;',
      ),
    );
    writeFileSync(
      join(dir, 'src', 'signalsLater.tsx'),
      "import { Later, type Todo } from './graphql';\n" +
        "import { todo } from './queries';\n" +
        'function Comments({ todo }: { todo: Todo }) {\n  return <ul>{todo.comments({ first: 7 }).map((comment) => <li key={comment.body}>{comment.body}</li>)}</ul>;\n}\n' +
        'export function Signals() {\n  const current = todo.data.value;\n  if (!current) return null;\n' +
        '  return <article><h1>{current.text}</h1><Later pending="…"><Comments todo={current} /></Later></article>;\n}\n' +
        // What the part reads, also read by a computed (queries.ts `author`): it comes with the first part.
        'function Byline({ todo }: { todo: Todo }) {\n  return <p>{todo.author?.name}</p>;\n}\n' +
        'export function Authored() {\n  const current = todo.data.value;\n  return current && <Later pending="…"><Byline todo={current} /></Later>;\n}\n' +
        // What the part reads, also read by an effect (Detail.tsx `note()`): the same.
        'function Note({ todo }: { todo: Todo }) {\n  return <p>{todo.note()}</p>;\n}\n' +
        'export function Noted() {\n  const current = todo.data.value;\n  return current && <Later pending="…"><Note todo={current} /></Later>;\n}\n',
    );
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it(
    'api.live() data in <Later>: the live query has the part (step 2); what a computed or an effect also reads comes with the first part',
    async () => {
      const compiler = await Compiler.create(
        resolveConfig({
          root: dir,
          schema: 'schema.graphql',
          backend,
          keyFields: false,
          signals: true,
          later: 'defer',
        }),
      );
      try {
        const result = compiler.transform(join(dir, 'src', 'signalsLater.tsx'))!;
        expect(result.diagnostics).toEqual([]);
        expect(result.code).toContain(
          '<Later pending="…" $parts={[{ label: "signalsLater_Signals_Comments", of: current, has: [["comments_41d61a09","*","body"]] }]}>',
        );
        const checked = compiler.check();
        const live = checked.operations.find((operation) => operation.name === 'queries_todoQueryQuery')!;
        // Byline reads author.name, which queries.ts's computed `author` reads too, and Note reads note(), which Detail.tsx's effect
        // reads: each comes with the first part (no part of their own), and each <Later> defers nothing.
        expect(live.parts).toEqual([
          { label: 'signalsLater_Signals_Comments', fragment: 'signalsLater_Comments_todo', path: ['todo_ddac779b'] },
        ]);
        expect(flat(live.document)).toContain(
          '...signalsLater_Comments_todo @defer(label: "signalsLater_Signals_Comments")',
        );
        expect(flat(live.document)).toContain('...signalsLater_Byline_todo');
        expect(flat(live.document)).not.toContain('signalsLater_Authored_Byline');
        expect(
          checked.diagnostics
            .filter((diagnostic) => diagnostic.file.endsWith('signalsLater.tsx'))
            .map((diagnostic) => `${diagnostic.code} ${diagnostic.line}:${diagnostic.column}`),
        ).toEqual(['TACTIQL1345 16:40', 'TACTIQL1345 23:40']);
      } finally {
        compiler.close();
      }
    },
    compileLimit(1),
  );

  it(
    "the oracle: a signals component renders with the live query's first part, <Later>'s children once their part came",
    async () => {
      const compiler = await Compiler.create(
        resolveConfig({
          root: dir,
          schema: 'schema.graphql',
          backend,
          keyFields: false,
          signals: true,
          later: 'defer',
        }),
      );
      try {
        const { code } = compiler.transform(join(dir, 'src', 'signalsLater.tsx'))!;
        const { document } = compiler
          .check()
          .operations.find((operation) => operation.name === 'queries_todoQueryQuery')!;
        const schema = buildSchema(readFileSync(join(dir, 'schema.graphql'), 'utf8'));
        const author = { id: 'u1', name: 'Ada', avatar: () => 'avatar', todos: [] };
        const rootValue = {
          todo: ({ id }: { id: string }) => ({
            id,
            text: `todo ${id}`,
            done: true,
            tags: ['a'],
            note: () => 'note',
            author,
            comments: ({ first }: { first?: number }) =>
              Array.from({ length: first ?? 1 }, (_, index) => ({ id: `c${index}`, body: `comment ${index}`, author })),
          }),
        };
        // The first part: the document without its deferred spreads; every part: without @defer. Read through the development guard.
        const answer = (parts: 'first' | 'all') => {
          const sent =
            parts === 'all'
              ? document.replace(/\s*@defer\(label:\s*"[^"]*"\)/g, '')
              : document.replace(/\.\.\.[\w$]+\s*@defer\(label:\s*"[^"]*"\)/g, '');
          const result = executeSync({ schema, document: parse(sent), rootValue, variableValues: { id: '1' } });
          expect(result.errors).toBeUndefined();
          const data = guardData(
            JSON.parse(JSON.stringify(result.data)),
            { kind: 'query', name: 'queries_todoQueryQuery', id: 'todo', document: sent },
            { id: '1' },
          ) as Record<string, unknown>;
          return Object.values(data)[0];
        };
        // <Later> as the runtime decides: its children once every path of has is there on the objects $parts reaches.
        const has = (value: unknown, path: readonly string[]): boolean =>
          value == null ||
          !path.length ||
          (path[0] === '*'
            ? Array.isArray(value) && value.every((item) => has(item, path.slice(1)))
            : typeof value === 'object' &&
              path[0]! in value &&
              has((value as Record<string, unknown>)[path[0]!], path.slice(1)));
        const render = (data: unknown, leak = false): string => {
          const text = (node: unknown): string =>
            Array.isArray(node)
              ? node.map(text).join('')
              : node == null || typeof node === 'boolean'
                ? ''
                : String(node);
          const Later = (props: {
            $parts?: { of: unknown; has: string[][] }[];
            pending: unknown;
            children: () => unknown;
          }) =>
            text(
              leak || (props.$parts ?? []).every((part) => part.has.every((path) => has(part.of, path)))
                ? props.children()
                : props.pending,
            );
          const $h = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) =>
            typeof type === 'function'
              ? type({
                  ...props,
                  ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}),
                })
              : text(children);
          const source = stripTypeScriptTypes(
            jsxToCalls(code!)
              .replace(/import[^;]*;/g, '')
              .replace(/\bexport\s+(?=function)/g, ''),
          );
          const module = new Function('$h', 'Later', 'todo', `${source}\nreturn { Signals };`) as (
            ...args: unknown[]
          ) => { Signals: () => unknown };
          return text(module($h, Later, { data: { value: data } }).Signals());
        };
        expect(render(answer('first'))).toBe('todo 1…');
        expect(render(answer('all'))).toBe(
          'todo 1' + Array.from({ length: 7 }, (_, index) => `comment ${index}`).join(''),
        );
        // And it would see <Later>'s children rendered before their part came.
        expect(() => render(answer('first'), true)).toThrow(/comments_41d61a09/);
      } finally {
        compiler.close();
      }
    },
    compileLimit(1),
  );
});
