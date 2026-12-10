/**
 * `startQuery(todo)` as compiled: `again(startQuery, artifact, variables, path, keys, todo)`
 * (src/again.ts) over the bindings' `startQuery`, against an in-process server with `node(id:)`.
 * The artifacts are what the compiler makes of
 *
 *   function Details({ todo }: { todo: Todo }) {
 *     const more = startQuery(todo);
 *     return <p>{todo.text}: {more.author}</p>;
 *   }
 *
 * (compiler/test/again.test.ts checks that): one request when Details mounts, one per mounted
 * Details, nothing while the key is `temporaryId()`'s, and an answer of null is an error for the
 * nearest boundary that names the object.
 */
import { Window } from 'happy-dom';
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { buildSchema, execute, parse } from 'graphql';
import { afterEach, describe, expect, it } from 'vitest';
import { again, isTemporaryKey, temporaryId, type OperationArtifact } from '../src/index.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
const { createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const bindings = await import('../src/react.ts');

const schema = buildSchema(`
  type Query { node(id: ID!): Node }
  interface Node { id: ID! }
  type Todo implements Node { id: ID! text: String! author: String! }
`);

/** What the compiler makes of `startQuery(todo)` in Details: the todo by its key, under `@include(if: $keyed)`. */
const detailsQuery: OperationArtifact = {
  kind: 'query',
  name: 'again_DetailsQuery',
  id: 'again-details',
  document: 'query again_DetailsQuery($id: ID!, $keyed: Boolean!) { node_ddac779b: node(id: $id) @include(if: $keyed) { __typename id ... on Todo { __typename author id } } }',
  typenames: ['Todo'],
  reads: { Todo: ['author'] },
  skip: { root: 'Query', unless: [['keyed']] },
  guards: ['keyed'],
} as OperationArtifact;

type Todo = { __typename: 'Todo'; id: string; text: string };

function createServer() {
  const server = {
    todos: new Map([['t1', { id: 't1', text: 'one', author: 'Ada' }], ['t2', { id: 't2', text: 'two', author: 'Grace' }]]),
    requests: [] as { operation: string; variables: Record<string, unknown> }[],
    client(): Client {
      return new Client({ url: 'http://localhost/graphql', exchanges: [cacheExchange, fetchExchange], fetch, preferGetMethod: false });
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { query: string; operationName: string; variables?: Record<string, unknown> };
    server.requests.push({ operation: body.operationName, variables: body.variables ?? {} });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const rootValue = { node: ({ id }: { id: string }) => { const todo = server.todos.get(id); return todo && { __typename: 'Todo', ...todo }; } };
    const result = await execute({ schema, document: parse(body.query), rootValue, variableValues: body.variables ?? {}, typeResolver: () => 'Todo' });
    return Response.json(result);
  };
  return server;
}

/** Details as compiled. */
function Details({ todo }: { todo: Todo }) {
  const more = again<{ author: string }>(bindings.startQuery as never, detailsQuery, { id: todo.id, keyed: !isTemporaryKey(todo.id) }, ['node_ddac779b'], ['id'], todo);
  return h('p', null, `${todo.text}: ${more.author}`);
}

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLElement | undefined;
const render = (client: Client, todos: readonly Todo[]) => {
  if (!root) {
    container = window.document.createElement('div') as unknown as HTMLElement;
    window.document.body.appendChild(container as never);
    root = createRoot(container);
  }
  root.render(h(bindings.Provider as never, { value: client },
    h(bindings.QueryBoundary as never, { pending: 'loading', fallback: (error: Error) => `error: ${error.message}` }, ...todos.map((todo) => h(Details, { key: todo.id, todo })))));
};
const text = () => container?.textContent ?? '';
afterEach(() => {
  root?.unmount();
  root = undefined;
  container?.remove();
});

const todo = (id: string, text: string): Todo => ({ __typename: 'Todo', id, text });

describe('startQuery(todo): the same object again, by its key (React)', () => {
  it('asks the todo by its key when Details mounts, once per mounted Details', async () => {
    const server = createServer();
    render(server.client(), [todo('t1', 'one'), todo('t2', 'two')]);
    await until(() => expect(text()).toBe('one: Adatwo: Grace'));
    expect(server.requests).toEqual([
      { operation: 'again_DetailsQuery', variables: { id: 't1', keyed: true } },
      { operation: 'again_DetailsQuery', variables: { id: 't2', keyed: true } },
    ]);
  });

  it('sends nothing while the key is temporaryId()\'s, and asks once the todo has the key the server gave it', async () => {
    const server = createServer();
    const client = server.client();
    const pending = todo(temporaryId(), 'one');
    render(client, [pending]);
    await until(() => expect(text()).toBe('loading'));
    // Still nothing after a few rechecks.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(text()).toBe('loading');
    expect(server.requests).toEqual([]);
    // The mutation's answer gives it its key: the parent renders it with that key.
    render(client, [todo('t1', 'one')]);
    await until(() => expect(text()).toBe('one: Ada'));
    expect(server.requests).toEqual([{ operation: 'again_DetailsQuery', variables: { id: 't1', keyed: true } }]);
  });

  it('an answer of null is an error for the QueryBoundary, naming the todo', async () => {
    const server = createServer();
    server.todos.delete('t2');
    render(server.client(), [todo('t2', 'two')]);
    await until(() => expect(text()).toBe(
      'error: nogql: Todo id "t2" is not there any more: again_DetailsQuery asked for it again by its key and the server answered null.'));
  });
});
