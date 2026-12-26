/**
 * `startQuery(todo)`: the same object again, by its key (fixtures/again). The component's own
 * operation asks the object by its key, `node(id:)` or the config's `refetch` field, under
 * `@include(if: $keyed)` (false while the key is `temporaryId()`'s); the parent's fragment
 * selects the key only. What cannot be asked again is TACTIQL1348; a component that asks in every
 * row of a list with no guard is noted (TACTIQL1349), and the operations snapshot and `tactiql diff`
 * say how often it is asked. TACTIQL1342's note names it as the way to fetch a part only where it
 * is shown.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  Compiler,
  diffSnapshots,
  formatDiff,
  parseSnapshot,
  renderSnapshot,
  resolveConfig,
  snapshotOf,
  type BackendName,
  type Diagnostic,
} from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'again');
const module = (name: string) => join(root, 'src', 'again', `${name}.tsx`);
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
const show = (diagnostics: readonly Diagnostic[]) =>
  diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.line}:${diagnostic.column}`);

describe.each<BackendName>(['typescript', 'tsrs'])('startQuery(todo) on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
  }, compileLimit(1));
  afterAll(() => compiler.close());

  const transform = (name: string) => compiler.transform(module(name))!;
  const documents = (name: string) =>
    Object.fromEntries(transform(name).operations.map((operation) => [operation.name, flat(operation.document)]));
  /** With the notes of its operations, as `tactiql check` and a dev server have them. */
  const noted = (name: string) => {
    const result = transform(name);
    return [...result.diagnostics, ...compiler.notes(result.operations)];
  };

  it('asks the object by its key in an operation of its own; the parent selects the key', () => {
    const result = transform('details');
    expect(result.diagnostics).toEqual([]);
    expect(documents('details')).toMatchObject({
      details_DetailsQuery:
        'query details_DetailsQuery($id: ID!, $keyed: Boolean!) { node_ddac779b: node(id: $id) @include(if: $keyed) { __typename id ... on Todo { __typename author { __typename id name } } } }',
      // Reads of todo itself stay in the parent's fragment.
      details_PageQuery:
        'query details_PageQuery($id: ID!) { todo_ddac779b: todo(id: $id) { __typename id ...details_Details_todo } } fragment details_Details_todo on Todo { __typename id text }',
    });
    // The call: the runtime's again, the object and the options where they are written.
    expect(result.code).toContain(
      'import { again as $tactiqlAgain, isTemporaryKey as $tactiqlIsTemporaryKey } from "@tactiql/runtime/react";',
    );
    expect(result.code).toContain(
      'const more = $tactiqlAgain(startQuery, $tactiql_details_DetailsQuery, { id: todo.id, keyed: !$tactiqlIsTemporaryKey(todo.id) }, ["node_ddac779b"], ["id"], todo);',
    );
    expect(result.code).toContain(', ["node_ddac779b"], ["id"], todo, { requestPolicy: \'network-only\' });');
    // Nothing is sent while the key is a temporary one: the root field is the only one, under @include.
    expect(result.code).toContain('"skip":{"root":"Query","unless":[["keyed"]]}');
  });

  it('a union with a member node(id:) cannot ask stays TACTIQL1348, naming that member (QA12: the union question)', () => {
    const result = transform('pinned');
    expect(show(result.diagnostics)).toEqual(['TACTIQL1348 5:16']);
    expect(result.diagnostics[0]!.recipe).toBe('read-with-parent');
    expect(result.diagnostics[0]!.message).toBe(
      'startQuery(pin) reads Pinned again by its key, through node(id:) as each of its members, and Board, one of them, ' +
        'cannot be asked so: Board does not implement Node. Make Board implement Node with an id, or read what PinnedTitle shows from "pin" itself: ' +
        'it comes with the query of the component that renders PinnedTitle, in the same request.',
    );
  });

  it("refuses what it cannot ask again, saying what works (TACTIQL1348); reads the result's own object again", () => {
    const result = transform('refused');
    expect(show(result.diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1348'))).toEqual([
      'TACTIQL1348 5:16',
      'TACTIQL1348 11:16',
      'TACTIQL1348 18:18',
      'TACTIQL1348 40:27',
    ]);
    const messages = result.diagnostics
      .filter((diagnostic) => diagnostic.code === 'TACTIQL1348')
      .map((diagnostic) => [diagnostic.recipe, diagnostic.message]);
    expect(messages[0]).toEqual([
      'config-refetch',
      expect.stringContaining("Add one to tactiql.config.ts, refetch: { Board: 'board' }"),
    ]);
    expect(messages[1]).toEqual([
      'read-with-parent',
      expect.stringContaining('Stats has none: no id, and no Query field takes fields of it as arguments'),
    ]);
    expect(messages[2]).toEqual([
      'row-component',
      expect.stringContaining('Render each item with a component of its own and call startQuery(todo) in it'),
    ]);
    expect(messages[3]).toEqual(['given-object', expect.stringContaining('Pass schema data Picked was given')]);
    // startQuery(more.author): the first answer's object, asked again once it is in.
    expect(documents('refused').refused_TwiceQuery2).toBe(
      'query refused_TwiceQuery2($id: ID!, $keyed: Boolean!) { node_ddac779b: node(id: $id) @include(if: $keyed) { __typename id ... on User { __typename name } } }',
    );
  });

  it('a component per row reads its item again; rows of a feed too', () => {
    expect(noted('feed').filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
    expect(documents('feed')).toMatchObject({
      feed_Feed_feedPagesQuery: expect.stringContaining('node { __typename id text ...feed_Author_todo } } pageInfo'),
      feed_AuthorQuery: expect.stringContaining(
        'node_ddac779b: node(id: $id) @include(if: $keyed) { __typename id ... on Todo { __typename author { __typename id name } } }',
      ),
    });
  });

  it('notes a request per row of a list with no guard (TACTIQL1349), not behind a guard or outside a list', () => {
    const notes = noted('feed').filter((diagnostic) => diagnostic.code === 'TACTIQL1349');
    expect(show(notes)).toEqual(['TACTIQL1349 14:109', 'TACTIQL1349 20:64']);
    expect(notes[0]!.message).toBe(
      '<Author todo={edge.node} /> renders Author for every item of todoPages.edges, and Author reads todo again with startQuery(todo): a request per ' +
        'item (feed_AuthorQuery), each sent as its row mounts. Behind a guard ({open && <Author todo={edge.node} />}) a row asks only when it shows it; ' +
        'Author reading todo itself asks it with the list, in one request. Or keep it with // tactiql-ignore TACTIQL1349 on the line before.',
    );
    expect(notes[1]!.recipe).toBe('on-demand');
    // Ignored: a tactiql-ignore comment on the line before keeps it (fetch-anyway); DoneOnly is behind a guard, One not in a list.
    // A guard on query data around a component that reads its object again saves the request: no TACTIQL1342 either.
    expect(show(noted('feed').filter((diagnostic) => diagnostic.code === 'TACTIQL1342'))).toEqual([]);
  });

  it('TACTIQL1342 names startQuery(todo) as the way to fetch a part only where it shows, or the config line its type needs', () => {
    const notes = noted('notes').filter((diagnostic) => diagnostic.code === 'TACTIQL1342');
    expect(
      notes.map((diagnostic) =>
        diagnostic.message.slice(diagnostic.message.indexOf('whatever it says. ') + 'whatever it says. '.length),
      ),
    ).toEqual([
      'Have Comments read todo again by its key, const more = startQuery(todo) in it, and read from more: a request of its own, sent only where it is shown, ' +
        'or keep it with // tactiql-ignore TACTIQL1342 on the line before.',
      'Have Title read board again by its key (const more = startQuery(board) in it, a request of its own sent only where it is shown) once the config ' +
        "says how: refetch: { Board: 'board' }, or keep it with // tactiql-ignore TACTIQL1342 on the line before.",
    ]);
  });

  it('the operations snapshot says how often it is asked, and tactiql diff when that changes', () => {
    const snapshot = snapshotOf(compiler, compiler.check().operations);
    const author = snapshot.operations.find((operation) => operation.name === 'feed_AuthorQuery')!;
    expect(author.asked).toEqual([
      'asked once per Author mounted',
      'asked once per item of todoPages.edges that renders Author',
      'asked once per item of todos that renders Author',
      'asked once per item of todos that renders Author, where a guard shows it',
    ]);
    const text = renderSnapshot(snapshot);
    expect(text).toContain(
      '}\n# asked once per Author mounted\n# asked once per item of todoPages.edges that renders Author\n',
    );
    // Read back as written.
    expect(parseSnapshot(text).operations.find((operation) => operation.name === 'feed_AuthorQuery')!.asked).toEqual(
      author.asked,
    );
    // Rendered in one place only before: the diff says the rows.
    const before = {
      operations: snapshot.operations.map((operation) =>
        operation.name === 'feed_AuthorQuery' ? { ...operation, asked: ['asked once per Author mounted'] } : operation,
      ),
    };
    const diff = diffSnapshots(before, snapshot);
    expect(diff.operations.find((operation) => operation.name === 'feed_AuthorQuery')!.changes).toEqual([
      { kind: 'asked', asked: author.asked, before: 'asked once per Author mounted' },
    ]);
    expect(formatDiff(diff, { ref: 'main', commit: 'abc', mergeBase: true })).toContain(
      '~ asked once per Author mounted; asked once per item of todoPages.edges that renders Author;',
    );
    // A new one says it on its line.
    const added = diffSnapshots(
      { operations: snapshot.operations.filter((operation) => operation.name !== 'feed_AuthorQuery') },
      snapshot,
    );
    expect(added.operations.find((operation) => operation.name === 'feed_AuthorQuery')!.changes[0]).toMatchObject({
      kind: 'new-operation',
      asked: author.asked,
    });
  });

  it('sends the key of the object an expression gives, the expression evaluated once; also for startPages (QA10 #5)', () => {
    const result = transform('either');
    expect(result.diagnostics).toEqual([]);
    // An expression is evaluated once, as written (QA12 #9): its keys are read off the binding it is handed in.
    expect(result.code).toContain(
      'const more = (($tactiql_object, ...$tactiql_rest) => $tactiqlAgain(startQuery, $tactiql_either_CoalescedQuery, ' +
        '{ id: $tactiql_object.id, keyed: !$tactiqlIsTemporaryKey($tactiql_object.id) }, ["node_ddac779b"], ["id"], $tactiql_object, ...$tactiql_rest))(primary ?? secondary);',
    );
    expect(result.code).toContain(
      '{ id: $tactiql_object.id, keyed: !$tactiqlIsTemporaryKey($tactiql_object.id) }, ["node_ddac779b"], ["id"], $tactiql_object, ...$tactiql_rest))(open ? a : b);',
    );
    expect(result.code).toContain('{ id: (todo!).id, keyed: !$tactiqlIsTemporaryKey((todo!).id) }');
    expect(result.code).toContain('{ id: (todo).id, keyed: !$tactiqlIsTemporaryKey((todo).id) }');
    expect(result.code).toContain('[{ id: (owner ?? fallback).id, after: $tactiql_param }, $tactiql_param]');
    // Both objects the expression may give select their key.
    const parent = documents('either').either_EitherTodoQuery!;
    expect(parent).toContain('...either_Coalesced_primary } todo_6eb47651: todo(id: "2") {');
    expect(parent).toContain('...either_Coalesced_secondary');
    expect(parent).toContain(
      'fragment either_Coalesced_primary on Todo { __typename id } fragment either_Coalesced_secondary on Todo { __typename id }',
    );
  });

  it('TACTIQL1349 is on the element that renders the component, also when a hook of it calls startQuery(todo) (QA10 #4)', () => {
    const notes = noted('hook').filter((diagnostic) => diagnostic.code === 'TACTIQL1349');
    expect(show(notes)).toEqual(['TACTIQL1349 16:36', 'TACTIQL1349 20:14']);
    expect(notes[0]!.message).toBe(
      '<Author key={todo.id} todo={todo} /> renders Author for every item of todos, and Author reads todo again, with startQuery(todo) in useMore: ' +
        'a request per item (hook_useMoreQuery), each sent as its row mounts. Behind a guard ({open && <Author key={todo.id} todo={todo} />}) a row ' +
        'asks only when it shows it; Author reading todo itself asks it with the list, in one request. Or keep it with // tactiql-ignore TACTIQL1349 on the line before.',
    );
    // Through Row: the element that renders Author, in Row.
    expect(notes[1]!.message).toContain('<Author todo={todo} /> renders Author for every item of todos');
    const snapshot = snapshotOf(compiler, compiler.check().operations);
    expect(snapshot.operations.find((operation) => operation.name === 'hook_useMoreQuery')!.asked).toEqual([
      'asked once per item of todos that renders Author',
    ]);
  });

  it("TACTIQL1349 for rows of a definition's list (api.fetch(defineQuery(...))), where the list is fetched, also when only the rows' module is checked; not behind a guard there (AL)", () => {
    const rows = module('definedRows');
    // Only the module of the rows is checked (`tactiql check definedRows.tsx`): the definition's notes that land in it are its own.
    const checked = compiler.check([rows]);
    expect(checked.operations.map((operation) => operation.name)).toEqual(['definedRows_DefinedRowQuery']);
    expect(checked.fed.map((operation) => operation.name)).toEqual(['defined_someTodosQuery']);
    const notes = compiler.checkedNotes(checked, [rows]).filter((diagnostic) => diagnostic.code === 'TACTIQL1349');
    // DefinedPage's rows, not GuardedPage's (`open && <DefinedRow ... />`: a row asks only when it shows it).
    expect(show(notes)).toEqual(['TACTIQL1349 13:35']);
    expect(notes[0]!.message).toBe(
      '<DefinedRow key={todo.id} todo={todo} /> renders DefinedRow for every item of todos, and DefinedRow reads todo again with startQuery(todo): ' +
        'a request per item (definedRows_DefinedRowQuery), each sent as its row mounts. Behind a guard ({open && <DefinedRow key={todo.id} todo={todo} />}) ' +
        'a row asks only when it shows it; DefinedRow reading todo itself asks it with the list, in one request. Or keep it with // tactiql-ignore TACTIQL1349 on the line before.',
    );
    // The definition's own module checked: the same note.
    expect(
      show(
        compiler
          .notes(compiler.check([module('defined').replace(/\.tsx$/, '.ts')]).operations)
          .filter((diagnostic) => diagnostic.code === 'TACTIQL1349'),
      ),
    ).toEqual(['TACTIQL1349 13:35']);
    // The operations snapshot says it too.
    const snapshot = snapshotOf(compiler, compiler.check().operations);
    expect(snapshot.operations.find((operation) => operation.name === 'definedRows_DefinedRowQuery')!.asked).toEqual([
      'asked once per item of todos that renders DefinedRow',
      'asked once per item of todos that renders DefinedRow, where a guard shows it',
    ]);
  });

  it('the snapshot counts the objects a row hands over: one twice is once, two are two (QA10 #10)', () => {
    expect(show(noted('mounts').filter((diagnostic) => diagnostic.code === 'TACTIQL1349'))).toEqual([
      'TACTIQL1349 11:59',
      'TACTIQL1349 11:82',
      'TACTIQL1349 17:59',
      'TACTIQL1349 17:82',
    ]);
    const snapshot = snapshotOf(compiler, compiler.check().operations);
    const details = snapshot.operations.find((operation) => operation.name === 'mounts_DetailsQuery')!;
    expect(details.asked).toEqual([
      'asked 2 times (todo, todo.parent) per item of todos that renders Details',
      'asked once per item of todos that renders Details',
    ]);
    const text = renderSnapshot(snapshot);
    expect(text).toContain('# asked 2 times (todo, todo.parent) per item of todos that renders Details\n');
    expect(parseSnapshot(text).operations.find((operation) => operation.name === 'mounts_DetailsQuery')!.asked).toEqual(
      details.asked,
    );
  });

  it('refetch(more) takes what startQuery(todo) returned; data read from it stays TACTIQL1066 (QA10 #8)', () => {
    const result = transform('refresh');
    expect(show(result.diagnostics)).toEqual(['TACTIQL1066 13:41']);
    expect(result.diagnostics[0]!.message).toContain('"author" is something else');
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])("startQuery(board) with the config's refetch on %s", (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, refetch: { Board: 'board' } }),
    );
  }, compileLimit(1));
  afterAll(() => compiler.close());

  it('asks the board by the field the config names', () => {
    expect(
      show(
        compiler.transform(module('refused'))!.diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1348'),
      ),
    ).toEqual(['TACTIQL1348 11:16', 'TACTIQL1348 18:18', 'TACTIQL1348 40:27']);
    const result = compiler.transform(module('board'))!;
    expect(result.diagnostics).toEqual([]);
    const operations = Object.fromEntries(
      result.operations.map((operation) => [operation.name, flat(operation.document)]),
    );
    expect(operations).toEqual({
      board_BoardTitleQuery:
        'query board_BoardTitleQuery($name: String!, $keyed: Boolean!) { board_023fdf6d: board(name: $name) @include(if: $keyed) { __typename name title } }',
      board_BoardPageQuery:
        'query board_BoardPageQuery($id: ID!) { todo_ddac779b: todo(id: $id) { __typename board { __typename ...board_BoardTitle_board } id } } ' +
        'fragment board_BoardTitle_board on Board { __typename name }',
    });
    expect(result.code).toContain(
      '{ name: board.name, keyed: !$tactiqlIsTemporaryKey(board.name) }, ["board_023fdf6d"], ["name"], board);',
    );
  });

  it('TACTIQL1342 says nothing for a component given only the key its type is asked by; one that reads the object too reads it from more (QA10 #9)', () => {
    const result = compiler.transform(module('boards'))!;
    const notes = [...result.diagnostics, ...compiler.notes(result.operations)].filter(
      (diagnostic) => diagnostic.code === 'TACTIQL1342',
    );
    expect(show(notes)).toEqual(['TACTIQL1342 22:36']);
    expect(notes[0]!.message).toContain(
      'what <BoardBoth key={todo.id} board={todo.board} /> reads (title, name) is fetched for every item of todos whatever it says. ' +
        'Have BoardBoth read those from what startQuery(board) in it returns instead of from board: that is a request of its own, sent only where it is shown',
    );
  });
});
