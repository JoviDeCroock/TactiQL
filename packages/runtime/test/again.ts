/**
 * `startQuery(todo)` as compiled: `again(startQuery, artifact, variables, path, keys, todo)` (src/again.ts),
 * the view library's own, against an in-process server with `node(id:)`. The artifacts are what the
 * compiler makes of
 *
 *   function Details({ todo }: { todo: Todo }) {
 *     const more = startQuery(todo);
 *     return <p>{todo.text}: {more.author}</p>;
 *   }
 *
 * (compiler/test/again.test.ts checks that). The same scenarios run in React and Preact
 * (`react-again.test.ts`, `preact-again.test.ts`): one request per mounted Details; nothing asked
 * while the key is `temporaryId()`'s, waiting on the client's optimistic overlays (no timer) until
 * the insert's mutation settles, with the server's key or taken back; an answer of null for the
 * boundary; and a mutation that changes the object while Details' request is on its way.
 */
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { buildSchema, execute, parse } from 'graphql';
import { pipe, subscribe } from 'wonka';
import { afterEach, describe, expect, it } from 'vitest';
import { isTemporaryKey, temporaryId, type OperationArtifact } from '../src/index.ts';
import { waitingForKeys } from '../src/again.ts';
import { gate, quiet, steady, until, type View } from './scenarios.ts';

export interface AgainBindings {
  Provider: unknown;
  QueryBoundary: unknown;
  startQuery: unknown;
  startMutation: unknown;
  again: unknown;
  refetch: unknown;
}

const schema = buildSchema(`
  type Query { node(id: ID!): Node todos: [Todo!]! }
  interface Node { id: ID! }
  type Todo implements Node { id: ID! text: String! author: String! }
  type Mutation { addTodo(text: String!): Todo! setAuthor(id: ID!, author: String!): Todo }
`);

/** The list's query: the rows, and what the parent's fragment for Details selects (the key, and todo.text). */
const listQuery: OperationArtifact = {
  kind: 'query', name: 'again_ListQuery', id: 'again-list',
  document: 'query again_ListQuery { todos { __typename id text } }',
  typenames: ['Todo'],
};

/** Details' own operation: the todo by its key, under `@include(if: $keyed)`. */
const detailsQuery: OperationArtifact = {
  kind: 'query', name: 'again_DetailsQuery', id: 'again-details',
  document: 'query again_DetailsQuery($id: ID!, $keyed: Boolean!) { node_ddac779b: node(id: $id) @include(if: $keyed) { __typename id ... on Todo { __typename author id } } }',
  typenames: ['Todo'],
  reads: { Todo: ['author'] },
  skip: { root: 'Query', unless: [['keyed']] },
  guards: ['keyed'],
} as OperationArtifact;

const addTodo: OperationArtifact = {
  kind: 'mutation', name: 'again_AddMutation', id: 'again-add',
  document: 'mutation again_AddMutation($text: String!) { addTodo(text: $text) { __typename id text } }',
  typenames: ['Todo'],
  optimistic: { keys: { Todo: ['id'] } },
  entities: { Todo: { keys: ['id'], fields: ['text'] } },
} as OperationArtifact;

const setAuthor: OperationArtifact = {
  kind: 'mutation', name: 'again_SetAuthorMutation', id: 'again-set-author',
  document: 'mutation again_SetAuthorMutation($id: ID!, $author: String!) { setAuthor(id: $id, author: $author) { __typename id author } }',
  typenames: ['Todo'],
  entities: { Todo: { keys: ['id'], fields: ['author'] } },
} as OperationArtifact;

type Todo = { __typename: 'Todo'; id: string; text: string };
type Request = { operation: string; variables: Record<string, unknown> };

/**
 * How many of the client's queries are open: started and not torn down yet, as the client's
 * operations show them (urql tears a query down once nothing subscribes to it any more).
 */
function openQueries(client: Client): () => number {
  const open = new Set<number>();
  pipe(client.operations$, subscribe((operation) => {
    if (operation.kind === 'query') open.add(operation.key);
    else if (operation.kind === 'teardown') open.delete(operation.key);
  }));
  return () => open.size;
}

function createServer() {
  const server = {
    todos: [{ id: 't1', text: 'one', author: 'Ada' }, { id: 't2', text: 'two', author: 'Grace' }],
    requests: [] as Request[],
    /** An answer waits on this after it is computed: what the server knew when the request came. */
    hold: (_request: Request): Promise<void> | undefined => undefined,
    /** The next addTodo fails. */
    failAdd: false,
    /** Todos node(id:) answers null for: deleted since the list was loaded. */
    gone: new Set<string>(),
    client(): Client {
      return new Client({ url: 'http://localhost/graphql', exchanges: [cacheExchange, fetchExchange], fetch, preferGetMethod: false });
    },
  };
  let added = 0;
  const rootValue = {
    todos: () => server.todos,
    node: ({ id }: { id: string }) => (server.gone.has(id) ? null : server.todos.find((todo) => todo.id === id) ?? null),
    addTodo: ({ text }: { text: string }) => {
      if (server.failAdd) throw new Error('Rejected');
      const todo = { id: `n${++added}`, text, author: 'Linus' };
      server.todos = [...server.todos, todo];
      return todo;
    },
    setAuthor: ({ id, author }: { id: string; author: string }) => {
      const todo = server.todos.find((each) => each.id === id);
      if (todo) todo.author = author;
      return todo;
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { query: string; operationName: string; variables?: Record<string, unknown> };
    const request = { operation: body.operationName, variables: body.variables ?? {} };
    server.requests.push(request);
    await new Promise((resolve) => setTimeout(resolve, 2));
    const result = await execute({ schema, document: parse(body.query), rootValue, variableValues: request.variables, typeResolver: () => 'Todo' });
    // Computed now, sent after the hold: an answer that was on its way while things changed.
    const answer = JSON.parse(JSON.stringify(result));
    await server.hold(request);
    return Response.json(answer);
  };
  return server;
}

export function againScenarios(view: View, bindings: AgainBindings): void {
  const { h } = view;
  const startQuery = bindings.startQuery as (artifact: OperationArtifact, variables?: Record<string, unknown>) => unknown;
  const again = bindings.again as <T>(start: unknown, artifact: OperationArtifact, variables: unknown, path: string[], keys: string[], source: unknown) => T;
  type Mutate = (artifact: OperationArtifact, field: string, variables: Record<string, unknown>, options?: unknown) => Promise<unknown>;
  const seen = { mutate: undefined as unknown as Mutate, more: [] as unknown[] };

  /** Details as compiled. */
  function Details({ todo }: { todo: Todo }) {
    const more = again<{ author: string }>(startQuery, detailsQuery, { id: todo.id, keyed: !isTemporaryKey(todo.id) }, ['node_ddac779b'], ['id'], todo);
    seen.more.push(more);
    return h('p', null, `${todo.text}: ${more.author}`);
  }
  /** Each row in a boundary of its own, which shows `waiting` while its Details waits. */
  function List() {
    const data = startQuery(listQuery) as { todos: Todo[] };
    seen.mutate = (bindings.startMutation as () => Mutate)();
    return h('div', null, ...data.todos.map((todo) =>
      h(bindings.QueryBoundary, { key: todo.id, pending: 'waiting;', fallback: (error: Error) => `error: ${error.message};` }, h(Details, { todo }))));
  }
  const render = (client: Client, tree: unknown) => view.render(h(bindings.Provider, { value: client }, h(bindings.QueryBoundary, { pending: 'loading' }, tree)));
  const asked = (server: ReturnType<typeof createServer>) => server.requests.filter((request) => request.operation === detailsQuery.name).map((request) => request.variables);
  const insert = (text: string) => {
    const id = temporaryId();
    return seen.mutate(addTodo, 'addTodo', { text }, { insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, text }, at: 'end' } })
      .catch((error: unknown) => error);
  };

  afterEach(() => view.unmount());

  it('asks the todo by its key when Details mounts, once per mounted Details', async () => {
    const server = createServer();
    render(server.client(), h(List, null));
    await until(() => expect(view.text()).toBe('one: Adatwo: Grace'));
    expect(asked(server)).toEqual([{ id: 't1', keyed: true }, { id: 't2', keyed: true }]);
  });

  it('an answer of null is an error for the boundary, naming the todo', async () => {
    const server = createServer();
    server.todos = [server.todos[1]!];
    // The list has t2; the server says it is gone when Details asks.
    server.gone.add('t2');
    render(server.client(), h(List, null));
    await until(() => expect(view.text()).toBe(
      'error: tactiql: Todo id "t2" is not there any more: again_DetailsQuery asked for it again by its key and the server answered null.;'));
  });

  describe('while the todo is an insert not on the server yet (its key from temporaryId())', () => {
    it('asks nothing and waits on the overlays, then asks by the key the server gave it', async () => {
      const server = createServer();
      const answer = gate();
      server.hold = (request) => (request.operation === addTodo.name ? answer.promise : undefined);
      render(server.client(), h(List, null));
      await until(() => expect(view.text()).toBe('one: Adatwo: Grace'));
      const added = insert('three');
      await until(() => expect(view.text()).toBe('one: Adatwo: Gracewaiting;'));
      expect(waitingForKeys()).toBe(1);
      expect(asked(server)).toHaveLength(2);
      answer.release();
      await added;
      await until(() => expect(view.text()).toBe('one: Adatwo: Gracethree: Linus'));
      expect(asked(server)).toEqual([{ id: 't1', keyed: true }, { id: 't2', keyed: true }, { id: 'n1', keyed: true }]);
      expect(waitingForKeys()).toBe(0);
    });

    it('the mutation fails: the row goes, Details with it, nothing is asked and nothing waits', async () => {
      const server = createServer();
      const answer = gate();
      server.failAdd = true;
      server.hold = (request) => (request.operation === addTodo.name ? answer.promise : undefined);
      render(server.client(), h(List, null));
      await until(() => expect(view.text()).toBe('one: Adatwo: Grace'));
      const added = insert('three');
      await until(() => expect(view.text()).toBe('one: Adatwo: Gracewaiting;'));
      answer.release();
      expect(await added).toBeInstanceOf(Error);
      await until(() => expect(view.text()).toBe('one: Adatwo: Grace'));
      expect(asked(server)).toHaveLength(2);
      expect(waitingForKeys()).toBe(0);
    });

    it('the parent unmounts while Details waits: nothing is asked, and the wait ends when the mutation settles', async () => {
      const server = createServer();
      const answer = gate();
      server.hold = (request) => (request.operation === addTodo.name ? answer.promise : undefined);
      const client = server.client();
      const open = openQueries(client);
      render(client, h(List, null));
      await until(() => expect(view.text()).toBe('one: Adatwo: Grace'));
      const added = insert('three');
      await until(() => expect(view.text()).toBe('one: Adatwo: Gracewaiting;'));
      render(client, h('p', null, 'elsewhere'));
      await until(() => expect(view.text()).toBe('elsewhere'));
      // React shows the new tree when it commits and lets go of the list's queries in the effects'
      // cleanup after that, on a busy machine after the mutation's answer: urql's document cache asks
      // a query still open again when a mutation returns its type. Unmounted is when none is open.
      await until(() => expect(open()).toBe(0));
      answer.release();
      await added;
      await until(() => expect(waitingForKeys()).toBe(0));
      await steady(() => expect(asked(server)).toEqual([{ id: 't1', keyed: true }, { id: 't2', keyed: true }]));
    });
  });

  it('a mutation that changes the todo settles while Details\' request is on its way: the screen ends on its value', async () => {
    const server = createServer();
    const first = gate();
    let held = false;
    // Details' first request for t1 is answered with what the server knew before the mutation, after it.
    server.hold = (request) => {
      if (request.operation !== detailsQuery.name || request.variables.id !== 't1' || held) return undefined;
      held = true;
      return first.promise;
    };
    server.todos = [server.todos[0]!];
    render(server.client(), h(List, null));
    await until(() => expect(held).toBe(true));
    await seen.mutate(setAuthor, 'setAuthor', { id: 't1', author: 'Barbara' });
    first.release();
    await until(() => expect(view.text()).toBe('one: Barbara'));
    await quiet();
    expect(view.text()).toBe('one: Barbara');
  });

  it('refetch(more) asks Details\' own query again, by the same key, and shows its answer', async () => {
    const server = createServer();
    server.todos = [server.todos[0]!];
    render(server.client(), h(List, null));
    await until(() => expect(view.text()).toBe('one: Ada'));
    server.todos[0]!.author = 'Barbara';
    await (bindings.refetch as (target: unknown) => Promise<void>)(seen.more.at(-1));
    await until(() => expect(view.text()).toBe('one: Barbara'));
    expect(asked(server)).toEqual([{ id: 't1', keyed: true }, { id: 't1', keyed: true }]);
    // The list's query is not asked again.
    expect(server.requests.filter((request) => request.operation !== detailsQuery.name)).toHaveLength(1);
  });
}
