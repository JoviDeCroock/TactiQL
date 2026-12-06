/**
 * Optimistic updates, against a real GraphQL executor behind urql's document cache and
 * Graphcache. The same scenarios run in React and Preact (`react-optimistic.test.ts`,
 * `preact-optimistic.test.ts`). The server answers from its state when a request
 * arrives and sends the answer after a delay the test picks, so a slow fetch carries
 * data from before a mutation that overtakes it.
 */
import { Client, cacheExchange, fetchExchange, type CombinedError } from '@urql/core';
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
import { buildSchema, execute, parse } from 'graphql';
import { afterEach, expect, it, vi } from 'vitest';
import { toDocument, unguarded, type OperationArtifact, type Pages } from '../src/index.ts';
import type { NextCallback, PageCallback, PageVariables } from '../src/pages.ts';
import { overlayCount } from '../src/optimistic.ts';
import type { Bindings, View } from './scenarios.ts';
import { until } from './scenarios.ts';

const schema = buildSchema(`
  type Query {
    todos(limit: Int): [Todo!]!
    todo(id: ID!): Todo
    todoPages(first: Int!, after: String): TodoConnection!
  }
  type Todo { id: ID! text: String! done: Boolean! }
  type TodoConnection { edges: [TodoEdge!]! pageInfo: PageInfo! }
  type TodoEdge { cursor: String! node: Todo! }
  type PageInfo { hasNextPage: Boolean! endCursor: String }
  type Mutation {
    toggleTodo(id: ID!): Todo
    setDone(id: ID!, done: Boolean!): Todo
  }
`);

interface Request {
  operation: string;
  variables: Record<string, unknown>;
  /** Mutations that had answered when this request arrived. */
  after: number;
}

interface Todo {
  id: string;
  text: string;
  done: boolean;
}

function createServer() {
  const server = {
    todos: Array.from({ length: 5 }, (_, index): Todo => ({ id: `t${index + 1}`, text: `todo ${index + 1}`, done: false })),
    requests: [] as Request[],
    /** Mutations answered so far. */
    answered: 0,
    /** Todos `setDone` leaves as they are. */
    locked: new Set<string>(),
    delay: (_request: Request, _number: number): number => 5,
    fail: (_request: Request): boolean => false,
    client(exchange = cacheExchange): Client {
      return new Client({ url: 'http://localhost/graphql', exchanges: [exchange, fetchExchange], fetch, preferGetMethod: false });
    },
  };
  const find = (id: string) => server.todos.find((todo) => todo.id === id) ?? null;
  const rootValue = {
    todos: ({ limit }: { limit?: number | null }) => server.todos.slice(0, limit ?? undefined),
    todo: ({ id }: { id: string }) => find(id),
    todoPages: ({ first, after }: { first: number; after?: string | null }) => {
      const start = after ? server.todos.findIndex((todo) => todo.id === after) + 1 : 0;
      const slice = server.todos.slice(start, start + first);
      return {
        edges: slice.map((node) => ({ cursor: node.id, node })),
        pageInfo: { hasNextPage: start + first < server.todos.length, endCursor: slice.at(-1)?.id ?? null },
      };
    },
    toggleTodo: ({ id }: { id: string }) => {
      const todo = find(id);
      if (todo) todo.done = !todo.done;
      return todo;
    },
    setDone: ({ id, done }: { id: string; done: boolean }) => {
      const todo = find(id);
      if (todo && !server.locked.has(id)) todo.done = done;
      return todo;
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { query: string; operationName: string; variables?: Record<string, unknown> };
    const request: Request = { operation: body.operationName, variables: body.variables ?? {}, after: server.answered };
    const number = server.requests.push(request);
    const mutation = body.query.trimStart().startsWith('mutation');
    const failed = server.fail(request);
    // The answer reflects the state on arrival, however long it takes to send.
    const result = failed
      ? { errors: [{ message: 'The server is down' }] }
      : JSON.parse(JSON.stringify(await execute({ schema, document: parse(body.query), rootValue, variableValues: request.variables })));
    await new Promise((resolve) => setTimeout(resolve, server.delay(request, number)));
    if (mutation) server.answered++;
    return Response.json(result);
  };
  return server;
}

const query = (name: string, document: string): OperationArtifact => ({ kind: 'query', name, id: name, document, typenames: ['Todo'] });

/**
 * `startQuery().todos({ limit })`, reading `id` and `done`. Each test passes its own
 * limit: @urql/preact keeps suspended queries by request key across clients.
 */
const todosQuery = query('TodosQuery', 'query TodosQuery($limit: Int) { todos(limit: $limit) { __typename id done } }');
/** `startQuery().todos({ limit })`. */
const firstQuery = query('FirstQuery', 'query FirstQuery($limit: Int) { todos(limit: $limit) { __typename id done } }');
/** `startQuery().todo({ id })`. */
const todoQuery = query('TodoQuery', 'query TodoQuery($id: ID!) { todo(id: $id) { __typename id done } }');
const feedQuery = query(
  'Feed_feedPagesQuery',
  'query Feed_feedPagesQuery($first: Int!, $after: String) { todoPages(first: $first, after: $after) { __typename ' +
    'edges { __typename cursor node { __typename id done } } pageInfo { __typename hasNextPage endCursor } } }',
);

const mutation = (name: string, document: string, optimistic = true): OperationArtifact => ({
  kind: 'mutation',
  name,
  id: name,
  document,
  typenames: ['Todo'],
  ...(optimistic ? { optimistic: { keys: { Todo: ['id'] } } } : {}),
});

/** What the compiler makes of `mutation.toggleTodo({ id }, { optimistic: { id, done } })`. */
const toggleMutation = mutation('ToggleMutation', 'mutation ToggleMutation($id: ID!) { toggleTodo(id: $id) { __typename id done } }');
const setDoneMutation = mutation(
  'SetDoneMutation',
  'mutation SetDoneMutation($id: ID!, $done: Boolean!) { setDone(id: $id, done: $done) { __typename id done } }',
);
/** The same without `optimistic`. */
const setDonePlain = mutation(
  'SetDonePlain',
  'mutation SetDonePlain($id: ID!, $done: Boolean!) { setDone(id: $id, done: $done) { __typename id done } }',
  false,
);

type Mutate = (artifact: OperationArtifact, field: string, variables: object, options?: object) => Promise<unknown>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const show = (todos: readonly { id: string; done: boolean }[]) => todos.map((todo) => `${todo.id}:${todo.done ? 'x' : 'o'}`).join(' ');

/** Whether any text after the first one showing `now` shows `before` again. */
const flashesBack = (texts: readonly string[], now: string, before: string) => {
  const first = texts.findIndex((text) => text.includes(now));
  return first >= 0 && texts.slice(first).some((text) => text.includes(before));
};

export function optimisticScenarios(view: View, bindings: Bindings): void {
  const { h, Suspense, Boundary } = view;
  const startQuery = bindings.startQuery as (artifact: OperationArtifact, variables?: object) => { todos: Todo[]; todo: Todo | null };
  const startPages = bindings.startPages as <T>(artifact: OperationArtifact, variables: PageVariables, page: PageCallback, next: NextCallback) => Pages<T>;
  const startMutation = bindings.startMutation as () => Mutate;
  const { refetch } = bindings;

  const app = (client: Client, children: unknown[]) =>
    h(bindings.Provider, { value: client }, h(Boundary, null, h(Suspense, { fallback: h('p', null, 'Loading') }, ...children)));

  const seen = {
    query: undefined as unknown,
    texts: [] as string[],
    mutate: undefined as unknown as Mutate,
    renders: { one: 0 },
    first: [] as string[],
    feed: undefined as Pages<unknown> | undefined,
  };

  let run = 100;
  function Todos() {
    const data = startQuery(todosQuery, { limit: run });
    seen.query = data;
    const text = show(data.todos);
    seen.texts.push(text);
    return h('p', null, text);
  }

  function First() {
    const data = startQuery(firstQuery, { limit: 2 });
    const text = show(data.todos);
    seen.first.push(text);
    return h('p', null, `first ${text}`);
  }

  function One() {
    const data = startQuery(todoQuery, { id: 't2' });
    seen.renders.one++;
    return h('p', null, `one ${data.todo ? show([data.todo]) : ''}`);
  }

  interface Connection {
    edges: { cursor: string; node: Todo }[];
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  }
  function Feed() {
    const feed = startPages<Connection>(
      feedQuery,
      (after = null) => [{ first: 2, after }, after],
      (data) => (data as { todoPages: Connection }).todoPages,
      (page) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : undefined),
    );
    seen.feed = feed as Pages<unknown>;
    const text = show(feed.pages.flatMap((page) => page.edges).map((edge) => edge.node));
    seen.texts.push(text);
    return h('p', null, text);
  }

  function Mutator() {
    seen.mutate = startMutation();
    return null;
  }

  afterEach(() => view.unmount());

  const start = (client: Client, ...children: unknown[]) => {
    run++;
    seen.texts = [];
    seen.first = [];
    seen.renders.one = 0;
    view.render(app(client, children));
    return client;
  };

  const text = () => view.text();
  const toggle = (id: string, done: boolean) => seen.mutate(toggleMutation, 'toggleTodo', { id }, { optimistic: { id, done } });
  const doneOf = (id: string) => (seen.query as { todos: Todo[] }).todos.find((todo) => todo.id === id)!.done;
  /** Whether no overlay is left: every query hands out urql's own data again. */
  const plain = (client: Client) => overlayCount(client) === 0;
  const todosAfter = (server: ReturnType<typeof createServer>, answered: number) =>
    server.requests.filter((request) => request.operation === 'TodosQuery' && request.after >= answered);

  it('hands out the very data urql gave when no overlay is in use', async () => {
    const server = createServer();
    const client = start(server.client(), h(Todos, { key: 'todos' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    // Reading the cache in a test is safe once nothing is in flight.
    expect(unguarded(seen.query)).toBe(client.readQuery(toDocument(todosQuery), { limit: run })?.data);
  });

  it('shows the optimistic value at once, then the server value, never the old one in between', async () => {
    const server = createServer();
    server.delay = (request) => (request.operation === 'ToggleMutation' ? 20 : 30);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    seen.texts = [];
    const done = toggle('t1', true);
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    // The patched data still reads like the response.
    expect(() => (seen.query as { todos: Record<string, unknown>[] }).todos[0]!.text).toThrow(/"text" was read/);
    expect(unguarded(await done)).toEqual({ __typename: 'Todo', id: 't1', done: true });
    // The overlay holds until the cache's refetch is in.
    await sleep(10);
    expect(plain(client)).toBe(false);
    await until(() => expect(plain(client)).toBe(true));
    expect(todosAfter(server, 1).length).toBe(1);
    expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
    expect(flashesBack(seen.texts, 't1:x', 't1:o')).toBe(false);
  });

  it('puts the old value back and rejects when the mutation fails', async () => {
    const server = createServer();
    server.delay = (request) => (request.operation === 'ToggleMutation' ? 40 : 5);
    server.fail = (request) => request.operation === 'ToggleMutation';
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    const done = toggle('t1', true);
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    // Data that arrives meanwhile is patched too, and refetch knows the patched root.
    await refetch(seen.query);
    expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
    const error = await done.then(() => undefined, (reason: CombinedError) => reason);
    expect(error?.name).toBe('CombinedError');
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    await until(() => expect(plain(client)).toBe(true));
  });

  for (const order of ['before', 'while'] as const) {
    it(`keeps the overlay when a fetch sent ${order} the mutation ran swallows the refetch, and asks again`, async () => {
      const server = createServer();
      server.delay = (request) => (request.operation === 'TodosQuery' ? 60 : 10);
      const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
      seen.texts = [];
      let refetching: Promise<void> | undefined;
      if (order === 'before') {
        refetching = refetch(seen.query);
        await sleep(5);
      }
      const done = toggle('t1', true);
      if (order === 'while') {
        await sleep(2);
        refetching = refetch(seen.query);
      }
      await done;
      // The fetch answers with data from before the mutation; urql dropped the cache's refetch meanwhile.
      await refetching;
      await sleep(20);
      expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
      await until(() => expect(todosAfter(server, 1).length).toBe(1));
      await until(() => expect(plain(client)).toBe(true));
      expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
      expect(flashesBack(seen.texts, 't1:x', 't1:o')).toBe(false);
    });
  }

  it('converges on the server value when two toggles answer in reverse order', async () => {
    const server = createServer();
    let mutations = 0;
    server.delay = (request) => (request.operation === 'ToggleMutation' ? (++mutations === 1 ? 50 : 5) : 10);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    seen.texts = [];
    // Each literal is computed from what is on screen, the first overlay included.
    const first = toggle('t1', !doneOf('t1'));
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    const second = toggle('t1', !doneOf('t1'));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    const [one, two] = await Promise.all([first, second]);
    expect([(one as Todo).done, (two as Todo).done]).toEqual([true, false]);
    expect(server.todos[0]!.done).toBe(false);
    await until(() => expect(plain(client)).toBe(true));
    await sleep(50);
    expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o');
  });

  it('keeps the confirmed value when the refetch after the mutation fails', async () => {
    const server = createServer();
    let failing = false;
    server.delay = () => 15;
    server.fail = (request) => failing && request.operation === 'TodosQuery';
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    seen.texts = [];
    failing = true;
    await toggle('t1', true);
    await until(() => expect(todosAfter(server, 1).length).toBe(1));
    await sleep(40);
    expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
    failing = false;
    await refetch(seen.query);
    await until(() => expect(plain(client)).toBe(true));
    expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
    expect(flashesBack(seen.texts, 't1:x', 't1:o')).toBe(false);
  });

  it('patches a query that mounts while the mutation runs from its first result, and survives an unmount', async () => {
    const server = createServer();
    server.delay = (request) => (request.operation === 'ToggleMutation' ? 60 : 5);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    const done = toggle('t1', true);
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    // A new query mounts, and the one that showed t1 goes away.
    view.render(app(client, [h(First, { key: 'first' }), h(Mutator, { key: 'mutator' })]));
    await until(() => expect(text()).toBe('first t1:x t2:o'));
    expect(seen.first.every((shown) => shown === 't1:x t2:o')).toBe(true);
    await done;
    await sleep(50);
    expect(text()).toBe('first t1:x t2:o');
    view.render(app(client, [h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' })]));
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    await until(() => expect(plain(client)).toBe(true));
  });

  it('re-renders only what the overlay changes, with stable identities', async () => {
    const server = createServer();
    server.delay = (request) => (request.operation.endsWith('Mutation') ? 60 : 5);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(One, { key: 'one' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:oone t2:o'));
    const renders = seen.renders.one;
    const done = [toggle('t1', true), toggle('t3', true)];
    await until(() => expect(text()).toBe('t1:x t2:o t3:x t4:o t5:oone t2:o'));
    await sleep(10);
    expect(seen.renders.one).toBe(renders);
    // Rendering again with the same overlays hands out the same object.
    const before = seen.query;
    view.render(app(client, [h(Todos, { key: 'todos' }), h(One, { key: 'one' }), h(Mutator, { key: 'mutator' })]));
    await sleep(10);
    expect(seen.query).toBe(before);
    await Promise.all(done);
    await until(() => expect(plain(client)).toBe(true));
  });

  it('patches every page of a feed and keeps the list consistent', async () => {
    const server = createServer();
    server.delay = (request) => (request.operation === 'ToggleMutation' ? 30 : 5);
    start(server.client(), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o'));
    await seen.feed!.loadMore();
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o'));
    seen.texts = [];
    const done = [toggle('t3', true), toggle('t1', true)];
    await until(() => expect(text()).toBe('t1:x t2:o t3:x t4:o'));
    await Promise.all(done);
    await sleep(60);
    expect(text()).toBe('t1:x t2:o t3:x t4:o');
    expect(flashesBack(seen.texts, 't3:x', 't3:o')).toBe(false);
    for (const shown of seen.texts) expect(shown.split(' ').length).toBe(new Set(shown.split(' ').map((item) => item.slice(0, 2))).size);
  });

  it('patches the list a reloading feed keeps on screen, and takes the value back there when the mutation fails', async () => {
    const server = createServer();
    let slow = false;
    server.delay = (request) => (request.operation === 'ToggleMutation' ? 40 : slow ? 150 : 5);
    server.fail = (request) => request.operation === 'ToggleMutation';
    start(server.client(), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o'));
    await seen.feed!.loadMore();
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o'));
    // `refetch(feed)` keeps the list on screen until the whole chain is in again.
    slow = true;
    const reloading = refetch(seen.feed);
    await sleep(5);
    const done = toggle('t3', true);
    await until(() => expect(text()).toBe('t1:o t2:o t3:x t4:o'), 100);
    expect(await done.then(() => 'resolved', () => 'rejected')).toBe('rejected');
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o'), 100);
    slow = false;
    await reloading;
    expect(text()).toBe('t1:o t2:o t3:o t4:o');
  });

  it('requests nothing again when the mutation fails: nothing changed on the server', async () => {
    const server = createServer();
    server.delay = (request) => (request.operation === 'ToggleMutation' ? 20 : 5);
    server.fail = (request) => request.operation === 'ToggleMutation';
    const client = start(server.client(), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o'));
    await seen.feed!.loadMore();
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o'));
    const before = server.requests.length;
    const done = toggle('t3', true);
    await until(() => expect(text()).toBe('t1:o t2:o t3:x t4:o'));
    expect(await done.then(() => 'resolved', () => 'rejected')).toBe('rejected');
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o'));
    await until(() => expect(plain(client)).toBe(true));
    await sleep(30);
    // The mutation only: urql's cache refetched every loaded page when the failed
    // mutation's result carried its typenames.
    expect(server.requests.slice(before).map((request) => request.operation)).toEqual(['ToggleMutation']);
  });

  it('lets Graphcache write the result, and a later write of its own show through', async () => {
    const server = createServer();
    server.delay = (request) => (request.operation.startsWith('SetDone') ? 20 : 5);
    start(server.client(graphcache()), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    seen.texts = [];
    const done = seen.mutate(setDoneMutation, 'setDone', { id: 't1', done: true }, { optimistic: { id: 't1', done: true } });
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    await done;
    await sleep(20);
    expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
    // The cache changes the value on its own (another mutation): the overlay does not mask it.
    await seen.mutate(setDonePlain, 'setDone', { id: 't1', done: false });
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    expect(flashesBack(seen.texts.slice(0, seen.texts.indexOf('t1:o t2:o t3:o t4:o t5:o', 1)), 't1:x', 't1:o')).toBe(false);
  });

  it("coexists with Graphcache's own optimistic layer, and the server's answer stays", async () => {
    const server = createServer();
    server.delay = (request) => (request.operation.startsWith('SetDone') ? 20 : 5);
    server.locked.add('t2');
    const exchange = graphcache({
      optimistic: { setDone: (args) => ({ __typename: 'Todo', id: args.id as string, done: args.done as boolean }) },
    });
    const client = start(server.client(exchange), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    await seen.mutate(setDoneMutation, 'setDone', { id: 't1', done: true }, { optimistic: { id: 't1', done: true } });
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    // The server answers something else than both optimistic values: its answer is what stays.
    const done = seen.mutate(setDoneMutation, 'setDone', { id: 't2', done: true }, { optimistic: { id: 't2', done: true } });
    await until(() => expect(text()).toBe('t1:x t2:x t3:o t4:o t5:o'));
    await done;
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    await until(() => expect(plain(client)).toBe(true));
  });

  it('warns in development when an optimistic value matches nothing on screen', async () => {
    const server = createServer();
    start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await seen.mutate(setDoneMutation, 'setDone', { id: 'new', done: true }, { optimistic: { id: 'new', done: true } });
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/SetDoneMutation matched nothing on screen \(Todo \{"id":"new"\}\)/));
    } finally {
      warn.mockRestore();
    }
  });

  it('explains an optimistic value the compiler did not see', async () => {
    const server = createServer();
    start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    expect(() => seen.mutate(setDonePlain, 'setDone', { id: 't1', done: true }, { optimistic: { id: 't1', done: true } })).toThrow(
      /SetDonePlain was called with an optimistic value the compiler did not see/,
    );
  });
}
