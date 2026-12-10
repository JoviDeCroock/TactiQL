/**
 * `startQuery(todo)`: the same object again, by its key (fixtures/again). The component's own
 * operation asks the object by its key, `node(id:)` or the config's `refetch` field, under
 * `@include(if: $keyed)` (false while the key is `temporaryId()`'s); the parent's fragment
 * selects the key only. What cannot be asked again is NOGQL1348; a component that asks in every
 * row of a list with no guard is noted (NOGQL1349), and the operations snapshot and `nogql diff`
 * say how often it is asked. NOGQL1342's note names it as the way to fetch a part only where it
 * is shown.
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, diffSnapshots, formatDiff, parseSnapshot, renderSnapshot, resolveConfig, snapshotOf, type BackendName, type Diagnostic } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'again');
const module = (name: string) => join(root, 'src', 'again', `${name}.tsx`);
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
const show = (diagnostics: readonly Diagnostic[]) => diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.line}:${diagnostic.column}`);

describe.each<BackendName>(['typescript', 'tsrs'])('startQuery(todo) on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
  }, 300_000);
  afterAll(() => compiler.close());

  const transform = (name: string) => compiler.transform(module(name))!;
  const documents = (name: string) => Object.fromEntries(transform(name).operations.map((operation) => [operation.name, flat(operation.document)]));
  /** With the notes of its operations, as `nogql check` and a dev server have them. */
  const noted = (name: string) => {
    const result = transform(name);
    return [...result.diagnostics, ...compiler.notes(result.operations)];
  };

  it('asks the object by its key in an operation of its own; the parent selects the key', () => {
    const result = transform('details');
    expect(result.diagnostics).toEqual([]);
    expect(documents('details')).toMatchObject({
      details_DetailsQuery:
        'query details_DetailsQuery($id: ID!, $keyed: Boolean!) { node_ddac779b: node(id: $id) @include(if: $keyed) { __typename id ... on Todo { __typename author { __typename id name } id } } }',
      // Reads of todo itself stay in the parent's fragment.
      details_PageQuery: 'query details_PageQuery($id: ID!) { todo_ddac779b: todo(id: $id) { __typename id ...details_Details_todo } } fragment details_Details_todo on Todo { __typename id text }',
    });
    // The call: the runtime's again, the object and the options where they are written.
    expect(result.code).toContain('import { again as $nogqlAgain, isTemporaryKey as $nogqlIsTemporaryKey } from "@nogql/runtime/react";');
    expect(result.code).toContain('const more = $nogqlAgain(startQuery, $nogql_details_DetailsQuery, { id: todo.id, keyed: !$nogqlIsTemporaryKey(todo.id) }, ["node_ddac779b"], ["id"], todo);');
    expect(result.code).toContain(', ["node_ddac779b"], ["id"], todo, { requestPolicy: \'network-only\' });');
    // Nothing is sent while the key is a temporary one: the root field is the only one, under @include.
    expect(result.code).toContain('"skip":{"root":"Query","unless":[["keyed"]]}');
  });

  it('refuses what it cannot ask again, saying what works (NOGQL1348); reads the result\'s own object again', () => {
    const result = transform('refused');
    expect(show(result.diagnostics.filter((diagnostic) => diagnostic.code === 'NOGQL1348'))).toEqual(['NOGQL1348 5:16', 'NOGQL1348 11:16', 'NOGQL1348 18:18', 'NOGQL1348 40:27']);
    const messages = result.diagnostics.filter((diagnostic) => diagnostic.code === 'NOGQL1348').map((diagnostic) => [diagnostic.recipe, diagnostic.message]);
    expect(messages[0]).toEqual(['config-refetch', expect.stringContaining("Add one to nogql.config.ts, refetch: { Board: 'board' }")]);
    expect(messages[1]).toEqual(['read-with-parent', expect.stringContaining('Stats has none: no id, and no Query field takes fields of it as arguments')]);
    expect(messages[2]).toEqual(['row-component', expect.stringContaining('Render each item with a component of its own and call startQuery(todo) in it')]);
    expect(messages[3]).toEqual(['given-object', expect.stringContaining('Pass schema data Picked was given')]);
    // startQuery(more.author): the first answer's object, asked again once it is in.
    expect(documents('refused').refused_TwiceQuery2).toBe(
      'query refused_TwiceQuery2($id: ID!, $keyed: Boolean!) { node_ddac779b: node(id: $id) @include(if: $keyed) { __typename id ... on User { __typename id name } } }');
  });

  it('a component per row reads its item again; rows of a feed too', () => {
    expect(noted('feed').filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
    expect(documents('feed')).toMatchObject({
      feed_Feed_feedPagesQuery: expect.stringContaining('node { __typename id text ...feed_Author_todo } } pageInfo'),
      feed_AuthorQuery: expect.stringContaining('node_ddac779b: node(id: $id) @include(if: $keyed) { __typename id ... on Todo { __typename author { __typename id name } id } }'),
    });
  });

  it('notes a request per row of a list with no guard (NOGQL1349), not behind a guard or outside a list', () => {
    const notes = noted('feed').filter((diagnostic) => diagnostic.code === 'NOGQL1349');
    expect(show(notes)).toEqual(['NOGQL1349 14:109', 'NOGQL1349 20:64']);
    expect(notes[0]!.message).toBe(
      '<Author todo={edge.node} /> renders Author for every item of todoPages.edges, and Author reads todo again with startQuery(todo): a request per ' +
      'item (feed_AuthorQuery), each sent as its row mounts. Behind a guard ({open && <Author todo={edge.node} />}) a row asks only when it shows it; ' +
      'Author reading todo itself asks it with the list, in one request. Or keep it with // nogql-ignore NOGQL1349 on the line before.');
    expect(notes[1]!.recipe).toBe('on-demand');
    // Ignored: a nogql-ignore comment on the line before keeps it (fetch-anyway); DoneOnly is behind a guard, One not in a list.
    // A guard on query data around a component that reads its object again saves the request: no NOGQL1342 either.
    expect(show(noted('feed').filter((diagnostic) => diagnostic.code === 'NOGQL1342'))).toEqual([]);
  });

  it('NOGQL1342 names startQuery(todo) as the way to fetch a part only where it shows, or the config line its type needs', () => {
    const notes = noted('notes').filter((diagnostic) => diagnostic.code === 'NOGQL1342');
    expect(notes.map((diagnostic) => diagnostic.message.slice(diagnostic.message.indexOf('whatever it says. ') + 'whatever it says. '.length))).toEqual([
      'Have Comments read todo again by its key, const more = startQuery(todo) in it, and read from more: a request of its own, sent only where it is shown, ' +
      'or keep it with // nogql-ignore NOGQL1342 on the line before.',
      'Have Title read board again by its key (const more = startQuery(board) in it, a request of its own sent only where it is shown) once the config ' +
      "says how: refetch: { Board: 'board' }, or keep it with // nogql-ignore NOGQL1342 on the line before.",
    ]);
  });

  it('the operations snapshot says how often it is asked, and nogql diff when that changes', () => {
    const snapshot = snapshotOf(compiler, compiler.check().operations);
    const author = snapshot.operations.find((operation) => operation.name === 'feed_AuthorQuery')!;
    expect(author.asked).toEqual([
      'asked once per Author mounted',
      'asked once per item of todoPages.edges that renders Author',
      'asked once per item of todos that renders Author',
      'asked once per item of todos that renders Author, where a guard shows it',
    ]);
    const text = renderSnapshot(snapshot);
    expect(text).toContain('}\n# asked once per Author mounted\n# asked once per item of todoPages.edges that renders Author\n');
    // Read back as written.
    expect(parseSnapshot(text).operations.find((operation) => operation.name === 'feed_AuthorQuery')!.asked).toEqual(author.asked);
    // Rendered in one place only before: the diff says the rows.
    const before = { operations: snapshot.operations.map((operation) => (operation.name === 'feed_AuthorQuery' ? { ...operation, asked: ['asked once per Author mounted'] } : operation)) };
    const diff = diffSnapshots(before, snapshot);
    expect(diff.operations.find((operation) => operation.name === 'feed_AuthorQuery')!.changes).toEqual([
      { kind: 'asked', asked: author.asked, before: 'asked once per Author mounted' },
    ]);
    expect(formatDiff(diff, { ref: 'main', commit: 'abc', mergeBase: true })).toContain('~ asked once per Author mounted; asked once per item of todoPages.edges that renders Author;');
    // A new one says it on its line.
    const added = diffSnapshots({ operations: snapshot.operations.filter((operation) => operation.name !== 'feed_AuthorQuery') }, snapshot);
    expect(added.operations.find((operation) => operation.name === 'feed_AuthorQuery')!.changes[0]).toMatchObject({ kind: 'new-operation', asked: author.asked });
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('startQuery(board) with the config\'s refetch on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, refetch: { Board: 'board' } }));
  }, 300_000);
  afterAll(() => compiler.close());

  it('asks the board by the field the config names', () => {
    expect(show(compiler.transform(module('refused'))!.diagnostics.filter((diagnostic) => diagnostic.code === 'NOGQL1348'))).toEqual(['NOGQL1348 11:16', 'NOGQL1348 18:18', 'NOGQL1348 40:27']);
    const result = compiler.transform(module('board'))!;
    expect(result.diagnostics).toEqual([]);
    const operations = Object.fromEntries(result.operations.map((operation) => [operation.name, flat(operation.document)]));
    expect(operations).toEqual({
      board_BoardTitleQuery: 'query board_BoardTitleQuery($name: String!, $keyed: Boolean!) { board_023fdf6d: board(name: $name) @include(if: $keyed) { __typename name title } }',
      board_BoardPageQuery: 'query board_BoardPageQuery($id: ID!) { todo_ddac779b: todo(id: $id) { __typename board { __typename ...board_BoardTitle_board } id } } ' +
        'fragment board_BoardTitle_board on Board { __typename name }',
    });
    expect(result.code).toContain('{ name: board.name, keyed: !$nogqlIsTemporaryKey(board.name) }, ["board_023fdf6d"], ["name"], board);');
  });
});
