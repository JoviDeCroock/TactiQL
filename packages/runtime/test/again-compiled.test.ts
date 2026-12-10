/**
 * `startQuery(object)` with the compiler's own output, against an in-process server with
 * `node(id:)`, on React and Preact, with urql's document cache and Graphcache.
 */
import { rmSync } from 'node:fs';
import { Client, cacheExchange as documentCache, fetchExchange } from '@urql/core';
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
import { buildSchema, execute, parse } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it } from 'vitest';
import { afterCacheExchange } from '../src/index.ts';
import { requestLog } from '../src/testing.ts';
import { gate, until } from './scenarios.ts';
import { build, scratch, viewOf, type Framework } from './compiled-project.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sdl = /* GraphQL */ `
  directive @defer(label: String, if: Boolean! = true) on FRAGMENT_SPREAD | INLINE_FRAGMENT
  interface Node { id: ID! }
  type Comment { id: ID! body: String! }
  type User implements Node { id: ID! name: String! }
  type Todo implements Node { id: ID! text: String! author: User! comments(first: Int): [Comment!]! }
  type Query { node(id: ID!): Node todo(id: ID!): Todo todos: [Todo!]! }
  type Mutation { addTodo(text: String!): Todo! removeTodo(id: ID!): Todo setAuthor(id: ID!, name: String!): Todo }
`;
/** graphql-js's execute() refuses a schema that declares @defer. */
const schema = buildSchema(sdl.replace(/^\s*directive @defer.*$/m, ''));

const app = `import { QueryBoundary, isStale, refetch, startMutation, startQuery, temporaryId, type Todo } from './graphql';

export const handles: {
  refetchMore?: () => Promise<void>;
  add?: (text: string) => Promise<unknown>;
  remove?: (id: string) => Promise<unknown>;
  setAuthor?: (id: string, name: string) => Promise<unknown>;
} = {};

export function Details({ todo }: { todo: Todo }) {
  const more = startQuery(todo);
  handles.refetchMore = () => refetch(more);
  return <p>{todo.text} by {more.author.name};</p>;
}

export function KeptDetails({ todo }: { todo: Todo }) {
  const more = startQuery(todo, { keepPrevious: true });
  return <p>{todo.text} by {more.author.name}{isStale(more) ? ' (stale)' : ''};</p>;
}

export function Selected({ id, kept }: { id: string; kept?: boolean }) {
  const todo = startQuery({ keepPrevious: true }).todo({ id });
  if (!todo) return <p>none</p>;
  return kept ? <KeptDetails todo={todo} /> : <Details todo={todo} />;
}

export function Twice({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return <p>none</p>;
  return <div><Details todo={todo} /><Details todo={todo} /></div>;
}

export function List() {
  const query = startQuery();
  const mutation = startMutation();
  handles.add = (text) => mutation.addTodo({ text }, { insert: { into: query.todos, value: { id: temporaryId(), text }, at: 'end' } });
  handles.remove = (id) => mutation.removeTodo({ id }).then((removed) => removed?.id);
  handles.setAuthor = (id, name) => mutation.setAuthor({ id, name }).then((changed) => changed?.author.name);
  return (
    <ul>
      {query.todos.map((todo) => (
        <li key={todo.id}>
          <QueryBoundary pending="waiting;" fallback={(error) => <span>error: {error.message};</span>}>
            <Details todo={todo} />
          </QueryBoundary>
        </li>
      ))}
    </ul>
  );
}
`;

type Request = { operation: string; variables: Record<string, unknown> };

function createServer() {
  const users = [{ id: 'u1', name: 'Ada' }, { id: 'u2', name: 'Grace' }, { id: 'u3', name: 'Linus' }];
  const server = {
    todos: [{ id: 't1', text: 'one', author: users[0]!, comments: [] }, { id: 't2', text: 'two', author: users[1]!, comments: [] }] as { id: string; text: string; author: { id: string; name: string }; comments: unknown[] }[],
    requests: [] as Request[],
    /** An answer waits on this after the server computed it. */
    hold: (_request: Request, _number: number): Promise<void> | undefined => undefined,
    failAdd: false,
    client(cache: 'document cache' | 'Graphcache'): Client {
      return new Client({ url: 'http://localhost/graphql', exchanges: [cache === 'Graphcache' ? graphcache() : documentCache, afterCacheExchange(), fetchExchange], fetch: fetch as never, preferGetMethod: false });
    },
  };
  let added = 0;
  const rootValue = {
    todos: () => server.todos,
    todo: ({ id }: { id: string }) => server.todos.find((todo) => todo.id === id) ?? null,
    node: ({ id }: { id: string }) => server.todos.find((todo) => todo.id === id) ?? null,
    addTodo: ({ text }: { text: string }) => {
      if (server.failAdd) throw new Error('Rejected');
      const todo = { id: `n${++added}`, text, author: users[2]!, comments: [] };
      server.todos = [...server.todos, todo];
      return todo;
    },
    removeTodo: ({ id }: { id: string }) => {
      const removed = server.todos.find((todo) => todo.id === id);
      server.todos = server.todos.filter((todo) => todo !== removed);
      return removed ?? null;
    },
    setAuthor: ({ id, name }: { id: string; name: string }) => {
      const todo = server.todos.find((each) => each.id === id);
      if (todo) todo.author = { id: `u-${name}`, name };
      return todo ?? null;
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { query: string; operationName: string; variables?: Record<string, unknown> };
    const request = { operation: body.operationName, variables: body.variables ?? {} };
    const number = server.requests.push(request) - 1;
    await new Promise((resolve) => setTimeout(resolve, 1));
    const result = await execute({ schema, document: parse(body.query), rootValue, variableValues: request.variables, typeResolver: () => 'Todo' });
    const answer = JSON.parse(JSON.stringify(result));
    await server.hold(request, number);
    return Response.json(answer);
  };
  return server;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const task = () => new Promise((resolve) => setTimeout(resolve, 0));
const tasks = async (count = 5) => {
  for (let round = 0; round < count; round++) await task();
};

describe.each<Framework>(['react', 'preact'])('startQuery(object) compiled (%s)', (framework) => {
  let built: Awaited<ReturnType<typeof build>> | undefined;
  const project = async () => (built ??= await build('again', framework, sdl, { 'App.tsx': app }, 'App.tsx'));
  const mount = async (client: Client, component: string, props: Record<string, unknown> = {}) => {
    const view = await viewOf(framework, window as never);
    const { Provider, QueryBoundary } = view.bindings;
    const tree = (name: string, given: Record<string, unknown>) =>
      view.h(Provider, { value: client }, view.h(QueryBoundary, { pending: 'loading;', fallback: (error: Error) => `failed: ${error.message}` }, view.h(built!.exports[name], given)));
    view.render(tree(component, props));
    return { ...view, show: (name: string, given: Record<string, unknown> = {}) => view.render(tree(name, given)) };
  };
  const details = (server: ReturnType<typeof createServer>) => server.requests.filter((request) => /Details/.test(request.operation)).map((request) => `${request.operation}(${request.variables.id})`);

  it('compiles', async () => {
    await project();
  }, 300_000);

  describe.each(['document cache', 'Graphcache'] as const)('%s', (cache) => {
    it('A1 the same object in two mounted components: how many requests (README: "One request per mounted component")', async () => {
      await project();
      const server = createServer();
      const client = server.client(cache);
      const log = requestLog(client);
      const view = await mount(client, 'Twice', { id: 't1' });
      try {
        await until(() => expect(view.text()).toBe('one by Ada;one by Ada;'));
        await tasks(10);
        // Both show the same data; what is sent is one request for both (urql shares the key), or one each.
        expect(details(server).length).toBeLessThanOrEqual(2);
        expect(log.sent.filter((line) => /Details/.test(line)).length, log.lines.join(' | ')).toBe(details(server).length);
      } finally {
        log.stop();
        view.unmount();
      }
    }, 300_000);

    it('A2 a list: one request per row, each row its own author, and every sent line is a request', async () => {
      await project();
      const server = createServer();
      const client = server.client(cache);
      const log = requestLog(client);
      const view = await mount(client, 'List');
      try {
        await until(() => expect(view.text()).toBe('one by Ada;two by Grace;'));
        await settle();
        await tasks(10);
        expect(details(server).sort()).toEqual(['App_DetailsQuery(t1)', 'App_DetailsQuery(t2)']);
        expect(log.sent.length, `${log.lines.join(' | ')} / ${server.requests.map((request) => request.operation).join(',')}`).toBe(server.requests.length);
      } finally {
        log.stop();
        view.unmount();
      }
    }, 300_000);

    // Preact: a subtree suspended under a Suspense is not rendered again with new props until it resolves (the page stays on
    // `loading;`, nothing is asked for the second object until the first one's answer comes): Preact's own, not startQuery(todo)'s.
    it.skipIf(framework === 'preact')('A3 the component is handed another object while the first one\'s answer is on its way: the late answer never shows under the later object', async () => {
      await project();
      const server = createServer();
      const first = gate();
      server.hold = (request) => (/Details/.test(request.operation) && request.variables.id === 't1' ? first.promise : undefined);
      const view = await mount(server.client(cache), 'Selected', { id: 't1' });
      try {
        await until(() => expect(details(server)).toEqual(['App_DetailsQuery(t1)']));
        view.show('Selected', { id: 't2' });
        await until(() => expect(view.text(), `the server saw ${server.requests.map((request) => `${request.operation}(${request.variables.id})`).join(', ')}`).toBe('two by Grace;'));
        first.release();
        await tasks(20);
        expect(view.text()).toBe('two by Grace;');
        // And back: the first object's own answer.
        view.show('Selected', { id: 't1' });
        await until(() => expect(view.text()).toBe('one by Ada;'));
      } finally {
        first.release();
        view.unmount();
      }
    }, 300_000);

    it('A4 startQuery(todo, { keepPrevious: true }) handed another object: pending while it loads, never the earlier object\'s data under it', async () => {
      await project();
      const server = createServer();
      const second = gate();
      server.hold = (request) => (/Details/.test(request.operation) && request.variables.id === 't2' ? second.promise : undefined);
      const view = await mount(server.client(cache), 'Selected', { id: 't1', kept: true });
      try {
        await until(() => expect(view.text()).toBe('one by Ada;'));
        const shown = new Set<string>();
        const watching = setInterval(() => shown.add(view.text()), 0);
        view.show('Selected', { id: 't2', kept: true });
        await until(() => expect(details(server)).toContain('App_KeptDetailsQuery(t2)'));
        await tasks(10);
        shown.add(view.text());
        // Pending: the boundary's fallback (React keeps the hidden earlier tree in the document).
        expect(view.text()).toMatch(/loading;$/);
        second.release();
        await until(() => expect(view.text()).toBe('two by Grace;'));
        clearInterval(watching);
        // The earlier object's data never shows under the later one: not "two by Ada", stale or not.
        expect([...shown].filter((text) => text.includes('two by Ada'))).toEqual([]);
      } finally {
        second.release();
        view.unmount();
      }
    }, 300_000);

    it('A5 the object is deleted on the server, then refetch(more): the boundary of that row says it is gone, the other rows stay', async () => {
      const { exports } = await project();
      const server = createServer();
      const view = await mount(server.client(cache), 'List');
      try {
        await until(() => expect(view.text()).toBe('one by Ada;two by Grace;'));
        await settle();
        // Deleted elsewhere: the list still holds t2 (the last Details rendered is t2's: handles.refetchMore is its).
        server.todos = server.todos.filter((todo) => todo.id !== 't2');
        const outcome = await exports.handles.refetchMore().then(() => 'resolved', (error: Error) => `rejected: ${error.message}`);
        await until(() => expect([outcome, view.text()]).toEqual(['resolved', 'one by Ada;error: nogql: Todo id "t2" is not there any more: App_DetailsQuery asked for it again by its key and the server answered null.;']));
      } finally {
        view.unmount();
      }
    }, 300_000);

    it('A6 a mutation changes what a row\'s own query shows: both queries update (README: "A mutation whose result is this todo updates both queries")', async () => {
      const { exports } = await project();
      const server = createServer();
      const client = server.client(cache);
      const log = requestLog(client);
      const view = await mount(client, 'List');
      try {
        await until(() => expect(view.text()).toBe('one by Ada;two by Grace;'));
        await settle();
        await exports.handles.setAuthor('t1', 'Barbara');
        await until(() => expect(view.text()).toBe('one by Barbara;two by Grace;'));
        await tasks(10);
      } finally {
        log.stop();
        view.unmount();
      }
    }, 300_000);
  });
});
