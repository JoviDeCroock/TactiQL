/**
 * Optimistic updates, against a real GraphQL executor behind urql's document cache and
 * Graphcache. The same scenarios run in React and Preact (`react-optimistic.test.ts`,
 * `preact-optimistic.test.ts`). The server answers from its state when a request
 * arrives and sends the answer after a delay the test picks, so a slow fetch carries
 * data from before a mutation that overtakes it.
 */
import { Client, CombinedError, cacheExchange, fetchExchange, subscriptionExchange, type Exchange, type ExecutionResult, type RequestPolicy } from '@urql/core';
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
import { buildSchema, execute, parse } from 'graphql';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { painted } from './preact-frames.ts';
import { afterCacheExchange, temporaryId, toDocument, unguarded, type OperationArtifact, type Pages } from '../src/index.ts';
import type { NextCallback, PageCallback, PageVariables } from '../src/pages.ts';
import { overlayCount } from '../src/optimistic.ts';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { lineOf, requestLog } from '../src/testing.ts';
import type { Bindings, View } from './scenarios.ts';
import { until } from './scenarios.ts';

/** The server's schema: the compiler's fixture `print-scenarios` compiles against the same text. */
export const optimisticSDL = `
  type Query {
    todos(limit: Int): [Todo!]!
    todo(id: ID!): Todo
    todoPages(first: Int!, after: String): TodoConnection!
    todoHistory(last: Int!, before: String): TodoConnection!
    mentions(first: Int): [Related!]!
    maybeTodos(limit: Int): [Todo]!
  }
  type Todo { id: ID! board: ID text: String! done: Boolean! serial: Int author: User note(locale: String): String related: Related links: [Related!]! }
  type User { id: ID! name: String! }
  type Team { id: ID! size: Int! lead: User }
  type Comment { id: ID! body: String! author: User }
  type CreatePayload { todo: Todo errors: [String!]! }
  union Related = User | Team
  type Refusal { reason: String! }
  union Outcome = Todo | Refusal
  union Starred = Todo | Team
  type TodoConnection { edges: [TodoEdge!]! pageInfo: PageInfo! }
  type TodoEdge { cursor: String! node: Todo! }
  type PageInfo { hasNextPage: Boolean! endCursor: String hasPreviousPage: Boolean! startCursor: String }
  type Mutation {
    toggleTodo(id: ID!): Todo
    setDone(id: ID!, done: Boolean!): Todo
    assign(id: ID!, author: ID): Todo
    rename(id: ID!, text: String!): Todo
    saveTodo(id: ID!, done: Boolean!, other: ID): SavePayload
    archive(id: ID!): Boolean!
    deleteTodo(id: ID!): Boolean!
    addTodo(text: String!): Todo!
    relate(id: ID!, to: ID): Todo
    lead(team: ID!, user: ID): Team
    comment(todo: ID!, body: String!, author: ID!): Comment!
    createTodo(text: String!): CreatePayload!
    setAll(done: Boolean!): [Todo!]!
    retitle(id: ID!, text: String!): Outcome!
    star(id: ID!): Starred
  }
  type SavePayload { todo: Todo }
  type Subscription { todoChanged: Todo! }
`;
const schema = buildSchema(optimisticSDL);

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
  board?: string;
  serial?: number;
  author?: { id: string; name: string } | null;
  /** A union: `{ __typename: 'User', id, name }` or `{ __typename: 'Team', id, size }`. */
  related?: Record<string, unknown> | null;
  links?: Record<string, unknown>[];
}

export function createServer() {
  const server = {
    todos: Array.from({ length: 5 }, (_, index): Todo => ({ id: `t${index + 1}`, text: `todo ${index + 1}`, done: false })),
    requests: [] as Request[],
    /** What \`mentions\` lists: Users and Teams. */
    mentions: [] as Record<string, unknown>[],
    /** Mutations answered so far. */
    answered: 0,
    /** Todos `setDone` leaves as they are. */
    locked: new Set<string>(),
    delay: (_request: Request, _number: number): number => 5,
    fail: (_request: Request): boolean => false,
    /** Answers `{ "data": null }`: neither data nor errors. */
    empty: (_request: Request): boolean => false,
    /** Holds the answer to a request until the promise it returns resolves. */
    hold: (_request: Request, _number: number): Promise<void> | undefined => undefined,
    /** Holds a request before the server runs it, until the promise it returns resolves. */
    arrive: (_request: Request): Promise<void> | undefined => undefined,
    /** Mutations run so far, in the order the server ran them. */
    ran: [] as Record<string, unknown>[],
    /** Ids `addTodo` gives: t6, t7, ... */
    serial: 5,
    /** The request policy of the clients it makes. */
    requestPolicy: 'cache-first' as RequestPolicy,
    client(exchange = cacheExchange, ...more: Exchange[]): Client {
      return new Client({ url: 'http://localhost/graphql', exchanges: [exchange, ...more, fetchExchange], requestPolicy: server.requestPolicy, fetch, preferGetMethod: false });
    },
  };
  const find = (id: string) => server.todos.find((todo) => todo.id === id) ?? null;
  // `note(locale)`: a field with arguments, derived from the todo.
  const note = (todo: Todo) => ({ ...todo, links: todo.links ?? [], note: ({ locale }: { locale: string }) => `${locale}:${todo.done}` });
  const rootValue = {
    todos: ({ limit }: { limit?: number | null }) => server.todos.slice(0, limit ?? undefined).map(note),
    todo: ({ id }: { id: string }) => find(id),
    mentions: ({ first }: { first?: number | null }) => server.mentions.slice(0, first ?? undefined),
    // A list whose items may be null: a null after the first todo.
    maybeTodos: ({ limit }: { limit?: number | null }) => server.todos.slice(0, limit ?? undefined).flatMap((todo, index) => (index === 0 ? [note(todo), null] : [note(todo)])),
    todoPages: ({ first, after }: { first: number; after?: string | null }) => {
      const start = after ? server.todos.findIndex((todo) => todo.id === after) + 1 : 0;
      const slice = server.todos.slice(start, start + first);
      return {
        edges: slice.map((node) => ({ cursor: node.id, node })),
        pageInfo: { hasNextPage: start + first < server.todos.length, endCursor: slice.at(-1)?.id ?? null, hasPreviousPage: start > 0, startCursor: slice[0]?.id ?? null },
      };
    },
    // The mirrored list (see mirror.ts): the todos reversed, read from its end. A `{ previous }`
    // feed over it shows, in list order, what a forward feed of the todos shows reversed.
    todoHistory: ({ last, before }: { last: number; before?: string | null }) => {
      const list = [...server.todos].reverse();
      const found = before ? list.findIndex((todo) => todo.id === before) : -1;
      const end = found < 0 ? list.length : found;
      const start = Math.max(0, end - last);
      const slice = list.slice(start, end);
      return {
        edges: slice.map((node) => ({ cursor: node.id, node })),
        pageInfo: { hasNextPage: false, endCursor: slice.at(-1)?.id ?? null, hasPreviousPage: start > 0, startCursor: slice[0]?.id ?? null },
      };
    },
    rename: ({ id, text }: { id: string; text: string }) => {
      const todo = find(id);
      if (todo) todo.text = text;
      return todo;
    },
    assign: ({ id, author }: { id: string; author: string | null }) => {
      const todo = find(id);
      if (todo) todo.author = author ? { id: author, name: 'confirmed' } : null;
      return todo;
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
    // A payload that returns another todo than the one it changed, or none (`other: "none"`).
    saveTodo: ({ id, done, other }: { id: string; done: boolean; other?: string | null }) => {
      const todo = find(id);
      if (todo && !server.locked.has(id)) todo.done = done;
      return { todo: other ? find(other) : todo };
    },
    archive: ({ id }: { id: string }) => {
      const todo = find(id);
      if (todo && !server.locked.has(id)) todo.done = true;
      return !!todo;
    },
    deleteTodo: ({ id }: { id: string }) => {
      const before = server.todos.length;
      server.todos = server.todos.filter((todo) => todo.id !== id);
      return server.todos.length < before;
    },
    setAll: ({ done }: { done: boolean }) => {
      for (const todo of server.todos) todo.done = done;
      return server.todos;
    },
    relate: ({ id, to }: { id: string; to?: string | null }) => {
      const todo = find(id);
      if (todo) todo.related = to ? { __typename: 'User', id: to, name: 'confirmed' } : null;
      return todo && note(todo);
    },
    // A team's lead: the mention with that id, its lead set (null to unset).
    lead: ({ team, user }: { team: string; user?: string | null }) => {
      const found = server.mentions.find((mention) => mention.__typename === 'Team' && mention.id === team);
      if (found) found.lead = user ? { id: user, name: 'confirmed' } : null;
      return found ?? null;
    },
    // A comment on a todo, by a user the server names: no todo changes.
    comment: ({ body, author }: { todo: string; body: string; author: string }) => ({ id: `c${++server.serial}`, body, author: { id: author, name: `user ${author}` } }),
    // A create the server refuses with errors in its payload: an empty text makes no todo.
    createTodo: ({ text }: { text: string }) => {
      if (!text.trim()) return { todo: null, errors: ['text is empty'] };
      const todo: Todo = { id: `t${++server.serial}`, text, done: false };
      server.todos.unshift(todo);
      return { todo, errors: [] };
    },
    // A union result: the todo renamed, or why not (an empty text).
    retitle: ({ id, text }: { id: string; text: string }) => {
      const todo = find(id);
      if (!todo || !text.trim()) return { __typename: 'Refusal', reason: todo ? 'text is empty' : 'no such todo' };
      todo.text = text;
      return { __typename: 'Todo', ...note(todo) };
    },
    // A union result a caller need not narrow: the todo starred (a star on its text), or the team of that id.
    star: ({ id }: { id: string }) => {
      const todo = find(id);
      if (todo) {
        todo.text = `${todo.text}*`;
        return { __typename: 'Todo', ...note(todo) };
      }
      return server.mentions.find((mention) => mention.__typename === 'Team' && mention.id === id) ?? null;
    },
    addTodo: ({ text }: { text: string }) => {
      const todo: Todo = { id: `t${++server.serial}`, text, done: false };
      server.todos.unshift(todo);
      return todo;
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { query: string; operationName: string; variables?: Record<string, unknown> };
    const request: Request = { operation: body.operationName, variables: body.variables ?? {}, after: server.answered };
    const number = server.requests.push(request);
    const mutation = body.query.trimStart().startsWith('mutation');
    await server.arrive(request);
    if (mutation) server.ran.push(request.variables);
    const hold = server.hold(request, number);
    const failed = server.fail(request);
    // The answer reflects the state on arrival, however long it takes to send.
    const result = server.empty(request)
      ? { data: null }
      : failed
      ? { errors: [{ message: 'The server is down' }] }
      : JSON.parse(JSON.stringify(await execute({ schema, document: parse(body.query), rootValue, variableValues: request.variables })));
    await new Promise((resolve) => setTimeout(resolve, server.delay(request, number)));
    await hold;
    if (mutation) server.answered++;
    return Response.json(result);
  };
  return server;
}

export const query = (name: string, document: string): OperationArtifact => ({ kind: 'query', name, id: name, document, typenames: ['Todo'] });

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

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const show = (todos: readonly { id: string; done: boolean }[]) => todos.map((todo) => `${todo.id}:${todo.done ? 'x' : 'o'}`).join(' ');

/** Whether any text after the first one showing `now` shows `before` again. */
const flashesBack = (texts: readonly string[], now: string, before: string) => {
  const first = texts.findIndex((text) => text.includes(now));
  return first >= 0 && texts.slice(first).some((text) => text.includes(before));
};

/** A promise the test resolves: holds a server answer until `release()`. */
export function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

/**
 * Catches code that queues microtasks without end, which freezes the event loop (and
 * vitest with it, so a test could never time out): past 10,000 microtasks queued
 * through the global with no timer firing in between, it stops queuing them, which
 * ends the loop, and the test fails.
 */
export function watchdog() {
  const original = globalThis.queueMicrotask;
  let streak = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const dog = {
    tripped: false,
    restore: () => {
      globalThis.queueMicrotask = original;
      clearTimeout(timer);
    },
  };
  globalThis.queueMicrotask = (callback) => {
    if (dog.tripped) return;
    if (++streak > 10_000) {
      dog.tripped = true;
      return;
    }
    timer ??= setTimeout(() => {
      streak = 0;
      timer = undefined;
    }, 0);
    original(callback);
  };
  return dog;
}

/**
 * With no overlay left, query operations are not stamped any more. The client's entry
 * points stay wrapped after its first mutation: query operations carry when they went to
 * the network, for the staleness rule; they still call the client's own.
 */
async function expectUnstamped(client: Client, execute: Client['executeRequestOperation'], reexecute: Client['reexecuteOperation']) {
  expect(client.executeRequestOperation).not.toBe(execute);
  expect(client.reexecuteOperation).not.toBe(reexecute);
  const result = await client.query(toDocument(todoQuery), { id: 't1' }, { requestPolicy: 'network-only' }).toPromise();
  expect(result.operation.context.tactiqlStamp).toBeUndefined();
  expect(result.operation.context.tactiqlSent).toMatchObject({ at: expect.any(Number) });
}

/** These scenarios never reset an error boundary: a view without `reset` runs them. */
export function optimisticScenarios(view: Omit<View, 'reset'>, bindings: Bindings): void {
  const { h, Suspense, Boundary } = view;
  const startQuery = bindings.startQuery as (artifact: OperationArtifact, variables?: object) => { todos: Todo[]; todo: Todo | null };
  const startPages = bindings.startPages as <T>(artifact: OperationArtifact, variables: PageVariables, page: PageCallback, next: NextCallback) => Pages<T>;
  const startPagesWith = bindings.startPages as <T>(artifact: OperationArtifact, variables: PageVariables, page: PageCallback, next: NextCallback, options: object) => Pages<T>;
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

  let dog: ReturnType<typeof watchdog> | undefined;
  beforeEach(() => {
    dog = watchdog();
  });
  afterEach(() => {
    view.unmount();
    dog?.restore();
    expect(dog?.tripped, 'the event loop was starved by microtasks queued without end').toBe(false);
  });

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

  /** `startQuery(kept, { limit }, { keepPrevious: true })`: the previous limit's data stays, stale, while another loads. */
  const keptQuery = query('KeptQuery', 'query KeptQuery($limit: Int) { todos(limit: $limit) { __typename id done } }');
  function Kept({ limit }: { limit: number }) {
    const data = (bindings.startQuery as (artifact: OperationArtifact, variables: object, options: object) => { todos: Todo[] })(keptQuery, { limit }, { keepPrevious: true });
    return h('p', null, `${show(data.todos.slice(0, 2))}${(bindings.isStale as (target: unknown) => boolean)(data) ? ' stale' : ''}`);
  }
  const caches = [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const;

  for (const outcome of ['fails', 'succeeds'] as const) {
    for (const [cacheName, cache] of caches) {
      it(`keepPrevious: the previous variables' data kept on screen shows the overlays pending now when a mutation ${outcome} (${cacheName})`, async () => {
        const server = createServer();
        const answer = gate();
        const settle = gate();
        const first = run + 1;
        const second = run + 1000;
        server.hold = ({ operation, variables }) => (operation === 'ToggleMutation' ? settle.promise : variables.limit === second ? answer.promise : undefined);
        server.fail = ({ operation }) => operation === 'ToggleMutation' && outcome === 'fails';
        const client = start(server.client(cache()), h(Kept, { key: 'kept', limit: first }), h(Mutator, { key: 'mutator' }));
        try {
          await until(() => expect(text()).toBe('t1:o t2:o'));
          const done = toggle('t1', true).then(() => 'confirmed', () => 'failed');
          await until(() => expect(text()).toBe('t1:x t2:o'));
          view.render(app(client, [h(Kept, { key: 'kept', limit: second }), h(Mutator, { key: 'mutator' })]));
          await until(() => expect(text()).toBe('t1:x t2:o stale'));
          settle.release();
          expect(await done).toBe(outcome === 'fails' ? 'failed' : 'confirmed');
          await until(() => expect(text()).toBe(`${outcome === 'fails' ? 't1:o' : 't1:x'} t2:o stale`));
          if (outcome === 'fails') expect(plain(client)).toBe(true);
          answer.release();
          await until(() => expect(text()).toBe(`${outcome === 'fails' ? 't1:o' : 't1:x'} t2:o`));
          await until(() => expect(plain(client)).toBe(true));
        } finally {
          answer.release();
          settle.release();
        }
      });
    }
  }

  for (const [cacheName, cache] of caches) {
    it(`keepPrevious: a subscription event patches the previous variables' data kept on screen (${cacheName})`, async () => {
      const server = createServer();
      const answer = gate();
      const first = run + 1;
      const second = run + 1000;
      server.hold = ({ variables }) => (variables.limit === second ? answer.promise : undefined);
      let sink: { next(result: ExecutionResult): void } | undefined;
      const events = subscriptionExchange({ forwardSubscription: () => ({ subscribe: (observer) => ((sink = observer), { unsubscribe: () => {} }) }) });
      const client = start(server.client(cache(), events), h(Kept, { key: 'kept', limit: first }));
      const changed: OperationArtifact = {
        kind: 'subscription',
        name: 'KeptChangedSubscription',
        id: 'kept-changed',
        document: 'subscription KeptChangedSubscription { todoChanged { __typename id done } }',
        typenames: ['Todo'],
        entities: { Todo: { keys: ['id'], fields: ['done'] } },
      };
      const iterator = (connect(client).subscription(changed, 'todoChanged') as AsyncIterable<unknown>)[Symbol.asyncIterator]();
      try {
        await until(() => expect(text()).toBe('t1:o t2:o'));
        const event = iterator.next();
        view.render(app(client, [h(Kept, { key: 'kept', limit: second })]));
        await until(() => expect(text()).toBe('t1:o t2:o stale'));
        await until(() => expect(sink).toBeDefined());
        sink!.next({ data: { todoChanged: { __typename: 'Todo', id: 't1', done: true } } });
        await event;
        await until(() => expect(text()).toBe('t1:x t2:o stale'));
      } finally {
        answer.release();
        void iterator.return?.();
      }
    });
  }

  // A first load whose request went out before a mutation settled, answered after it
  // (`refetch: false`, so nothing else asks): what shows is never older than the mutation's
  // result. The hook is no view until it commits, so the load itself asks once more.
  describe('a first load answered after a mutation settled', () => {
    const toggled: CompiledDefinition = {
      arity: 0,
      artifact: todosQuery,
      variables: () => [{ limit: 100 }, undefined],
      read: (data) => (data as { todos: Todo[] }).todos,
    };
    function Defined() {
      const todos = startQuery(toggled as unknown as OperationArtifact) as unknown as Todo[];
      const text = show(todos);
      seen.texts.push(text);
      return h('p', null, text);
    }
    function Paged() {
      const feed = startPages<{ todoPages: { edges: { node: Todo }[] } }>(
        feedQuery,
        (after = null) => [{ first: 5, after }, after],
        (data) => data as { todoPages: { edges: { node: Todo }[] } },
        () => null,
      );
      const text = show(feed.pages.flatMap((page) => page.todoPages.edges.map((edge) => edge.node)));
      seen.texts.push(text);
      return h('p', null, text);
    }
    const shapes = [
      ['a query', () => h(Todos, { key: 'view' }), 'TodosQuery'],
      ['a definition', () => h(Defined, { key: 'view' }), 'TodosQuery'],
      ['a feed', () => h(Paged, { key: 'view' }), 'Feed_feedPagesQuery'],
    ] as const;
    for (const [cacheName, cache] of caches) {
      for (const [shape, viewOf, operation] of shapes) {
        it(`${cacheName}: ${shape} never shows data older than the mutation's result`, async () => {
          const server = createServer();
          const answer = gate();
          server.hold = (request) => (request.operation === operation && server.requests.filter((sent) => sent.operation === operation).length === 1 ? answer.promise : undefined);
          const client = server.client(cache());
          // The mutation runs from a component that is on screen while the query loads.
          seen.mutate = undefined as unknown as Mutate;
          start(client, h(Mutator, { key: 'mutator' }));
          await until(() => expect(seen.mutate).toBeDefined());
          seen.texts = [];
          view.render(app(client, [viewOf(), h(Mutator, { key: 'mutator' })]));
          await until(() => expect(server.requests.some((request) => request.operation === operation)).toBe(true));
          try {
            await seen.mutate(toggleMutation, 'toggleTodo', { id: 't1' }, { optimistic: { id: 't1', done: true }, refetch: false });
          } finally {
            answer.release();
          }
          await until(() => expect(text()).toContain('t1:x'));
          await until(() => expect(plain(client)).toBe(true));
          await sleep(30);
          expect(text()).toContain('t1:x');
          expect(seen.texts.some((shown) => shown.includes('t1:o'))).toBe(false);
          // Asked once more, once.
          expect(server.requests.filter((request) => request.operation === operation).length).toBe(2);
        });
      }
    }
  });

  // With the rule of what is asked again (see refetch-rule.ts) a mounted query the result
  // patched in full is left alone; a first load sent before the result and answered after it
  // still never shows data older than it, and is asked once more.
  it('document cache: a first load answered after a result that patched another query in full is asked once more', async () => {
    const server = createServer();
    const listed: OperationArtifact = { ...todoQuery, name: 'ListedQuery', id: 'ListedQuery', document: todoQuery.document!.replace('TodoQuery', 'ListedQuery'), reads: { Todo: ['done'] } };
    const loading: OperationArtifact = { ...listed, name: 'LoadingQuery', id: 'LoadingQuery', document: todoQuery.document!.replace('TodoQuery', 'LoadingQuery') };
    const texts: string[] = [];
    function Listed() {
      const data = startQuery(listed, { id: 't1' }) as unknown as { todo: Todo };
      return h('p', null, `listed ${show([data.todo])};`);
    }
    function Loading() {
      const data = startQuery(loading, { id: 't1' }) as unknown as { todo: Todo };
      texts.push(show([data.todo]));
      return h('p', null, `loading ${show([data.todo])};`);
    }
    const answer = gate();
    server.hold = (request) => (request.operation === 'LoadingQuery' && server.requests.filter((sent) => sent.operation === 'LoadingQuery').length === 1 ? answer.promise : undefined);
    const client = server.client(cacheExchange);
    start(client, h(Listed, { key: 'listed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('listed t1:o;'));
    // A mount's effects run (Preact runs them after the next frame).
    await painted();
    // Its own boundary: the one around Listed would hide it while Loading suspends, and a hidden query is no view.
    view.render(app(client, [h(Listed, { key: 'listed' }), h(Suspense, { key: 'loading', fallback: null }, h(Loading, null)), h(Mutator, { key: 'mutator' })]));
    await until(() => expect(server.requests.some((request) => request.operation === 'LoadingQuery')).toBe(true));
    const toggleListed = { ...toggleMutation, entities: { Todo: { keys: ['id'], fields: ['done'] } } };
    try {
      await seen.mutate(toggleListed, 'toggleTodo', { id: 't1' }, { optimistic: { id: 't1', done: true } });
    } finally {
      answer.release();
    }
    await until(() => expect(text()).toBe('listed t1:x;loading t1:x;'));
    await sleep(60);
    expect(text()).toBe('listed t1:x;loading t1:x;');
    expect(texts).not.toContain('t1:o');
    // The patched query was left alone; the first load was asked once more.
    expect(server.requests.filter((request) => request.operation === 'ListedQuery')).toHaveLength(1);
    expect(server.requests.filter((request) => request.operation === 'LoadingQuery')).toHaveLength(2);
  });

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

  it('shows an optimistic value of api.mutation (connect(client)) in a mounted component', async () => {
    const server = createServer();
    server.delay = (request) => (request.operation === 'ToggleMutation' ? 20 : 5);
    const client = start(server.client(), h(Todos, { key: 'todos' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    const done = connect(client).mutation(toggleMutation, 'toggleTodo', { id: 't2' }, { optimistic: { id: 't2', done: true } }) as Promise<unknown>;
    await until(() => expect(text()).toBe('t1:o t2:x t3:o t4:o t5:o'));
    expect(server.answered).toBe(0);
    expect(unguarded(await done)).toEqual({ __typename: 'Todo', id: 't2', done: true });
    await until(() => expect(plain(client)).toBe(true));
    expect(text()).toBe('t1:o t2:x t3:o t4:o t5:o');
  });

  it('puts the old value back and rejects when the mutation fails', async () => {
    const server = createServer();
    // The failure waits for the refetch's answer on screen (Preact renders it after paint).
    const failure = gate();
    server.hold = (request) => (request.operation === 'ToggleMutation' ? failure.promise : undefined);
    server.fail = (request) => request.operation === 'ToggleMutation';
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    const done = toggle('t1', true);
    // Handled from the start: a failing step below reports itself, not this rejection.
    const settled = done.then(() => undefined, (reason: CombinedError) => reason);
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    // Data that arrives meanwhile is patched too, and refetch knows the patched root: the
    // screen renders the refetch's answer (Preact after paint), patched.
    const before = seen.query;
    await refetch(seen.query);
    await until(() => expect(seen.query).not.toBe(before));
    expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
    failure.release();
    const error = await settled;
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
      await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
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
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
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
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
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
    await until(() => expect(text()).toBe('first t1:x t2:o'));
    await sleep(50);
    expect(text()).toBe('first t1:x t2:o');
    view.render(app(client, [h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' })]));
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    await until(() => expect(plain(client)).toBe(true));
  });

  it('re-renders only what the overlay changes, with stable identities', async () => {
    const server = createServer();
    // The replies wait until the identities are checked: the overlays are still pending then, however slow the machine.
    const held = gate();
    server.hold = (request) => (request.operation.endsWith('Mutation') ? held.promise : undefined);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(One, { key: 'one' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:oone t2:o'));
    // Counted once mounting is over: Preact runs effects after paint (on a timer), where urql's
    // hook subscribes and renders once more. A timer set now fires after the ones set before.
    for (let last = -1; last !== seen.renders.one; ) {
      last = seen.renders.one;
      await sleep(50);
    }
    const renders = seen.renders.one;
    const done = [toggle('t1', true), toggle('t3', true)];
    try {
      await until(() => expect(text()).toBe('t1:x t2:o t3:x t4:o t5:oone t2:o'));
      await sleep(10);
      expect(seen.renders.one).toBe(renders);
      // Rendering again with the same overlays hands out the same object.
      const before = seen.query;
      view.render(app(client, [h(Todos, { key: 'todos' }), h(One, { key: 'one' }), h(Mutator, { key: 'mutator' })]));
      await sleep(10);
      expect(server.answered).toBe(0);
      expect(seen.query).toBe(before);
    } finally {
      held.release();
    }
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

  it('lets the event loop run when a refetch caused by an earlier mutation answers during a later one', async () => {
    const server = createServer();
    const refetched = gate();
    const second = gate();
    server.hold = ({ operation, variables, after }) =>
      operation === 'TodosQuery' && after === 1 ? refetched.promise
      : operation === 'SetDoneMutation' && variables.done === true ? second.promise
      : undefined;
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toContain('t1:o'));
    // The server answers false: the screen already agrees, so the overlay goes at once.
    await seen.mutate(setDoneMutation, 'setDone', { id: 't1', done: false }, { optimistic: { id: 't1', done: true } });
    await until(() => expect(plain(client)).toBe(true));
    await until(() => expect(todosAfter(server, 1)).toHaveLength(1));
    // The cache's refetch is still out, sent while no overlay existed, when the next mutation starts.
    const done = seen.mutate(setDoneMutation, 'setDone', { id: 't1', done: true }, { optimistic: { id: 't1', done: true } });
    await until(() => expect(server.requests.filter(({ operation }) => operation === 'SetDoneMutation')).toHaveLength(2));
    refetched.release();
    await until(() => expect(text()).toContain('t1:x'));
    await sleep(50);
    expect(text()).toContain('t1:x');
    second.release();
    await done;
    await until(() => expect(plain(client)).toBe(true));
    expect(text()).toContain('t1:x');
  });

  it('keeps the newest confirmed value when a refetch sent before the mutation fails, and lets the client go', async () => {
    const server = createServer();
    const older = gate();
    let failing = false;
    server.fail = ({ operation }) => failing && operation === 'TodosQuery';
    server.hold = ({ operation, after }) => (failing && operation === 'TodosQuery' && after === 0 ? older.promise : undefined);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    const execute = client.executeRequestOperation;
    const reexecute = client.reexecuteOperation;
    await until(() => expect(text()).toContain('t1:o'));
    const requests = server.requests.length;
    failing = true;
    const refreshed = refetch(seen.query).catch((error: Error) => error);
    await until(() => expect(server.requests).toHaveLength(requests + 1));
    await toggle('t1', true);
    failing = false;
    older.release();
    expect(await refreshed).toBeInstanceOf(Error);
    await until(() => expect(text()).toContain('t1:x'));
    await until(() => expect(todosAfter(server, 1)).toHaveLength(1), 250);
    await until(() => expect(plain(client)).toBe(true), 250);
    await expectUnstamped(client, execute, reexecute);
  });

  it('keeps a confirmed value that the screen agrees with when an older request answers after it', async () => {
    const server = createServer();
    const older = gate();
    let holding = false;
    server.hold = ({ operation }) => (holding && operation === 'TodosQuery' ? older.promise : undefined);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toContain('t1:o'));
    const requests = server.requests.length;
    // A refetch reads `done: true` on the server and is held; the mutation then sets it back.
    server.todos[0]!.done = true;
    holding = true;
    const refetched = refetch(seen.query);
    await until(() => expect(server.requests).toHaveLength(requests + 1));
    try {
      await seen.mutate(setDoneMutation, 'setDone', { id: 't1', done: false }, { optimistic: { id: 't1', done: false } });
      expect(server.todos[0]!.done).toBe(false);
      expect(text()).toContain('t1:o');
      seen.texts = [];
      holding = false;
      older.release();
      await refetched;
      await sleep(70);
      expect(seen.texts.filter((shown) => shown.includes('t1:x'))).toEqual([]);
      expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o');
      await until(() => expect(plain(client)).toBe(true));
    } finally {
      older.release();
      await refetched;
    }
  });

  it('lets a confirmed overlay go when the last query that showed it changes variables', async () => {
    const server = createServer();
    const old = gate();
    let oldLimit: number | undefined;
    server.hold = ({ operation, variables, after }) =>
      operation === 'TodosQuery' && variables.limit === oldLimit && after >= 1 ? old.promise : undefined;
    const client = server.client();
    const execute = client.executeRequestOperation;
    const reexecute = client.reexecuteOperation;
    start(client, h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toContain('t1:o'));
    oldLimit = run;
    await client.query(toDocument(todosQuery), { limit: run + 1 }).toPromise();
    await toggle('t1', true);
    await until(() => expect(todosAfter(server, 1)).toHaveLength(1));
    try {
      run++;
      view.render(app(client, [h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' })]));
      await until(() => expect(server.requests.some(({ variables }) => variables.limit === run)).toBe(true));
      await until(() => expect(text()).toContain('t1:x'));
      await until(() => expect(plain(client)).toBe(true), 500);
      await expectUnstamped(client, execute, reexecute);
    } finally {
      old.release();
    }
  });

  it('keeps an older pending edit covered by a newer confirmed one, after the refetch too', async () => {
    const server = createServer();
    const first = gate();
    server.hold = ({ operation, variables }) => (operation === 'SetDoneMutation' && variables.done ? first.promise : undefined);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toContain('t1:o'));
    const older = seen.mutate(setDoneMutation, 'setDone', { id: 't1', done: true }, { optimistic: { id: 't1', done: true } });
    try {
      await until(() => expect(text()).toContain('t1:x'));
      seen.texts = [];
      await seen.mutate(setDoneMutation, 'setDone', { id: 't1', done: false }, { optimistic: { id: 't1', done: false } });
      await until(() => expect(todosAfter(server, 1)).toHaveLength(1));
      await sleep(30);
      expect(server.todos[0]!.done).toBe(false);
      expect(text()).toContain('t1:o');
      expect(seen.texts.filter((shown) => shown.includes('t1:x'))).toEqual([]);
    } finally {
      first.release();
      await older;
    }
    // The older mutation then succeeds, answering true although the server ran it first:
    // the server's value, from a refetch after it settled, is what stays.
    expect(seen.texts.filter((shown) => shown.includes('t1:x'))).toEqual([]);
    await until(() => expect(plain(client)).toBe(true));
    expect(text()).toContain('t1:o');
    expect(todosAfter(server, 2).length).toBeGreaterThan(0);
  });

  it('shows a nested object written over null when it has every key the query selects there, and keeps null otherwise', async () => {
    const server = createServer();
    const answer = gate();
    server.hold = ({ operation }) => (operation === 'AssignMutation' ? answer.promise : undefined);
    // What the compiler tells the runtime about a query's nullable objects: the keys it selects there.
    const detail: OperationArtifact = {
      ...query('AuthorQuery', 'query AuthorQuery { todo(id: "t1") { __typename id author { __typename id name } } }'),
      nullable: { 'todo.author': { __typename: 0, id: 0, name: 0 } },
    };
    const more: OperationArtifact = {
      ...query('HandleQuery', 'query HandleQuery { todo(id: "t1") { __typename id author { __typename id name handle: name } } }'),
      nullable: { 'todo.author': { __typename: 0, id: 0, name: 0, handle: 0 } },
    };
    const assign: OperationArtifact = {
      ...mutation('AssignMutation', 'mutation AssignMutation($id: ID!, $author: ID) { assign(id: $id, author: $author) { __typename id author { __typename id name } } }'),
      optimistic: { keys: { Todo: ['id'] }, fields: { author: { keys: { User: ['id'] } } } },
    };
    function Author() {
      return h('p', null, startQuery(detail).todo!.author?.name ?? 'unassigned');
    }
    function Handle() {
      const author = startQuery(more).todo!.author as { handle: string } | null;
      return h('p', null, author ? ` @${author.handle}` : ' nobody');
    }
    start(server.client(), h(Author, { key: 'author' }), h(Handle, { key: 'handle' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('unassigned nobody'));
    const done = seen.mutate(assign, 'assign', { id: 't1', author: 'u1' }, { optimistic: { id: 't1', author: { id: 'u1', name: 'optimistic' } } });
    try {
      // The second query selects a key the optimistic value does not have: it keeps its null.
      await until(() => expect(text()).toBe('optimistic nobody'), 200);
    } finally {
      answer.release();
      await done;
    }
    await until(() => expect(text()).toBe('confirmed @confirmed'));
  });

  it('keeps every loaded page when the mutation that changed what the next-page callback reads fails', async () => {
    const server = createServer();
    const answer = gate();
    server.hold = ({ operation }) => (operation === 'ToggleMutation' ? answer.promise : undefined);
    server.fail = ({ operation }) => operation === 'ToggleMutation';
    function Capped() {
      const feed = startPages<Connection>(
        feedQuery,
        (after = null) => [{ first: 2, after }, after],
        (data) => (data as { todoPages: Connection }).todoPages,
        (data) => {
          const page = data as Connection;
          return page.pageInfo.hasNextPage && !page.edges[0]?.node.done ? page.pageInfo.endCursor : undefined;
        },
      );
      seen.feed = feed as Pages<unknown>;
      const shown = show(feed.pages.flatMap(({ edges }) => edges.map(({ node }) => node)));
      seen.texts.push(shown);
      return h('p', null, shown);
    }
    start(server.client(), h(Capped, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o'));
    await seen.feed!.loadMore();
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o'));
    const done = toggle('t1', true).catch((error: Error) => error);
    // The overlay decorates the pages; which pages are loaded is the server's to say.
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o'));
    answer.release();
    expect(await done).toBeInstanceOf(Error);
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o'), 300);
  });

  it('keeps object identities when the server confirms exactly the optimistic value', async () => {
    const server = createServer();
    const answer = gate();
    const refetched = gate();
    server.hold = ({ operation, after }) =>
      operation === 'ToggleMutation' ? answer.promise : operation === 'TodosQuery' && after > 0 ? refetched.promise : undefined;
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toContain('t1:o'));
    const done = toggle('t1', true);
    try {
      await until(() => expect(text()).toContain('t1:x'));
      const before = unguarded(seen.query as { todos: Todo[] });
      answer.release();
      await done;
      await until(() => expect(todosAfter(server, 1)).toHaveLength(1));
      await sleep(30);
      const after = unguarded(seen.query as { todos: Todo[] });
      expect(after.todos[0]).toBe(before.todos[0]);
      expect(after).toBe(before);
    } finally {
      answer.release();
      refetched.release();
      await done;
    }
    await until(() => expect(plain(client)).toBe(true));
  });

  it('shows an object that two fields of one query select, and leaves a field the query did not select alone', async () => {
    const server = createServer();
    const answer = gate();
    server.hold = ({ operation }) => (operation === 'SetDoneMutation' ? answer.promise : undefined);
    const twice = query(
      'TwiceQuery',
      'query TwiceQuery { left: todo(id: "t1") { __typename id done } right: todo(id: "t1") { __typename id done } minimal: todo(id: "t1") { __typename id text } }',
    );
    function Twice() {
      const data = startQuery(twice) as unknown as Record<'left' | 'right' | 'minimal', Todo>;
      expect(Object.keys(unguarded(data).minimal)).not.toContain('done');
      return h('p', null, [data.left.done, data.right.done, data.minimal.text].join('/'));
    }
    const client = start(server.client(), h(Twice, { key: 'twice' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('false/false/todo 1'));
    const done = seen.mutate(setDoneMutation, 'setDone', { id: 't1', done: true }, { optimistic: { id: 't1', done: true } });
    try {
      await until(() => expect(text()).toBe('true/true/todo 1'));
    } finally {
      answer.release();
      await done;
    }
    await until(() => expect(plain(client)).toBe(true));
  });

  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    it(`converges after three renames, the second failing, answering in order ${order.join('')}`, async () => {
      const server = createServer();
      const names = ['one', 'two', 'three'];
      const gates = names.map(gate);
      server.fail = ({ operation, variables }) => operation === 'RenameMutation' && variables.text === 'two';
      server.hold = ({ operation, variables }) => (operation === 'RenameMutation' ? gates[names.indexOf(String(variables.text))]!.promise : undefined);
      const title = query('TitleQuery', 'query TitleQuery { todo(id: "t1") { __typename id text } }');
      const rename = mutation('RenameMutation', 'mutation RenameMutation($id: ID!, $text: String!) { rename(id: $id, text: $text) { __typename id text } }');
      function Title() {
        return h('p', null, startQuery(title).todo!.text);
      }
      const client = start(server.client(), h(Title, { key: 'title' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('todo 1'));
      const replies = names.map((value) =>
        seen.mutate(rename, 'rename', { id: 't1', text: value }, { optimistic: { id: 't1', text: value } }).catch((error: Error) => error));
      try {
        await until(() => expect(server.requests.filter(({ operation }) => operation === 'RenameMutation')).toHaveLength(3));
        await until(() => expect(text()).toBe('three'));
        for (const index of order) {
          gates[index]!.release();
          const reply = await replies[index];
          if (index === 1) expect(reply).toBeInstanceOf(Error);
          else expect(reply).toMatchObject({ text: names[index] });
        }
        expect(server.todos[0]!.text).toBe('three');
        await until(() => expect(plain(client)).toBe(true));
        await until(() => expect(text()).toBe('three'));
      } finally {
        for (const { release } of gates) release();
        await Promise.all(replies);
      }
    });
  }

  // Right after the first render Preact's hook is not subscribed yet (it subscribes after
  // paint): the answers to the refetch and to the request the overlay asks for reach no
  // view, and the overlay still has to learn of them.
  it('lets a confirmed overlay go when an older refetch answers right after mount', async () => {
    const server = createServer();
    const older = gate();
    const first = server.todos[0]!;
    let held = false;
    server.hold = ({ operation }) => (held && operation === 'TodosQuery' ? older.promise : undefined);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toContain('t1:o'));
    const requests = server.requests.length;
    first.done = true;
    held = true;
    const refetched = refetch(seen.query);
    await until(() => expect(server.requests).toHaveLength(requests + 1));
    try {
      await seen.mutate(setDoneMutation, 'setDone', { id: 't1', done: false }, { optimistic: { id: 't1', done: false } });
      expect(text()).toContain('t1:o');
      seen.texts = [];
      held = false;
      older.release();
      await refetched;
      await until(() => expect(plain(client)).toBe(true), 800);
      expect(seen.texts.filter((value) => value.includes('t1:x'))).toEqual([]);
      expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o');
    } finally {
      older.release();
      await refetched.catch(() => undefined);
    }
  });

  // Two mutations of one field at the same time: their results say what the server held
  // after each, not in which order it ran them. Graphcache shows the one that answered
  // last and refetches nothing; what stays on screen must be the server's final value.
  for (const exchange of ['document cache', 'Graphcache'] as const) {
    for (const ran of ['in order', 'reversed'] as const) {
      for (const answered of ['in order', 'reversed'] as const) {
        it(`shows the server's value after two overlapping edits with ${exchange}, run ${ran}, answered ${answered}`, async () => {
          const server = createServer();
          const values = [true, false];
          const arrivals = values.map(gate);
          const answers = values.map(gate);
          const which = (request: Request) => (request.operation === 'SetDoneMutation' ? values.indexOf(request.variables.done as boolean) : -1);
          server.arrive = (request) => arrivals[which(request)]?.promise;
          server.hold = (request) => answers[which(request)]?.promise;
          const client = start(server.client(exchange === 'Graphcache' ? graphcache() : cacheExchange), h(Todos, { key: 'todos' }), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
          await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:ot1:o t2:o'));
          const replies = values.map((done) => seen.mutate(setDoneMutation, 'setDone', { id: 't1', done }, { optimistic: { id: 't1', done } }));
          const order = (sequence: typeof ran) => (sequence === 'in order' ? [0, 1] : [1, 0]);
          try {
            for (const index of order(ran)) {
              arrivals[index]!.release();
              await until(() => expect(server.ran).toHaveLength(index === order(ran)[0] ? 1 : 2));
            }
            for (const index of order(answered)) {
              answers[index]!.release();
              await replies[index];
            }
            const final = server.todos[0]!.done ? 'x' : 'o';
            await until(() => expect(plain(client)).toBe(true));
            await until(() => expect(text()).toBe(`t1:${final} t2:o t3:o t4:o t5:ot1:${final} t2:o`));
            await sleep(30);
            expect(text()).toBe(`t1:${final} t2:o t3:o t4:o t5:ot1:${final} t2:o`);
          } finally {
            for (const { release } of [...arrivals, ...answers]) release();
            await Promise.allSettled(replies);
          }
        });
      }
    }
  }

  // The same with the answer of the query asked again held: the first result does not ask it
  // while the other edit runs (a request before the second answers settles nothing); once both
  // answered, it is asked once, and the overlay goes when that answers.
  it("asks two overlapping edits' query once, after both answered, and lets their overlay go when it answers, on Graphcache", async () => {
    const server = createServer();
    const values = [true, false];
    const answers = values.map(gate);
    const reasks = [gate(), gate()];
    let asked = 0;
    let mutating = false;
    const which = (request: Request) => (request.operation === 'SetDoneMutation' ? values.indexOf(request.variables.done as boolean) : -1);
    server.hold = (request) => answers[which(request)]?.promise ?? (mutating && request.operation === 'TodosQuery' ? reasks[asked++]?.promise : undefined);
    const client = start(server.client(graphcache(), afterCacheExchange()), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    const log = requestLog(client);
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    mutating = true;
    const todos = () => server.requests.filter((request) => request.operation === 'TodosQuery').length;
    const replies = values.map((done) => seen.mutate(setDoneMutation, 'setDone', { id: 't1', done }, { optimistic: { id: 't1', done } }));
    try {
      await until(() => expect(server.ran).toHaveLength(2));
      answers[0]!.release();
      await replies[0];
      // Nothing asked while the second edit runs.
      await sleep(30);
      expect(todos(), log.lines.join(' | ')).toBe(1);
      expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o');
      answers[1]!.release();
      await replies[1];
      // Asked once, after both.
      await until(() => expect(todos()).toBe(2));
      await sleep(30);
      expect(todos(), log.lines.join(' | ')).toBe(2);
      expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o');
      reasks[0]!.release();
      await until(() => expect(plain(client), log.lines.join(' | ')).toBe(true));
      expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o');
    } finally {
      for (const { release } of [...answers, ...reasks]) release();
      await Promise.allSettled(replies);
    }
  });

  it('matches objects by every part of a composite key, without coercing numbers and strings', async () => {
    const server = createServer();
    Object.assign(server.todos[0]!, { board: 'a', serial: 7 });
    Object.assign(server.todos[1]!, { board: 'b', serial: 7 });
    const invalid = gate();
    const valid = gate();
    server.fail = ({ operation }) => operation === 'WrongKeyMutation';
    server.hold = ({ operation }) => (operation === 'WrongKeyMutation' ? invalid.promise : operation === 'CompositeMutation' ? valid.promise : undefined);
    const keyed = query('KeyedQuery', 'query KeyedQuery { todos(limit: 2) { __typename board serial id done } }');
    function Keyed() {
      return h('p', null, show(startQuery(keyed).todos));
    }
    const edit = (name: string): OperationArtifact => ({
      ...mutation(name, `mutation ${name}($id: ID!, $done: Boolean!) { setDone(id: $id, done: $done) { __typename board serial done } }`),
      optimistic: { keys: { Todo: ['board', 'serial'] } },
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = start(server.client(), h(Keyed, { key: 'keyed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o'));
    const wrong = seen.mutate(edit('WrongKeyMutation'), 'setDone', { id: 't1', done: false }, { optimistic: { board: 'a', serial: '7', done: true } })
      .catch((error: Error) => error);
    try {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('matched nothing on screen'));
      await sleep(20);
      expect(text()).toBe('t1:o t2:o');
    } finally {
      invalid.release();
      expect(await wrong).toBeInstanceOf(Error);
      warn.mockRestore();
    }
    const right = seen.mutate(edit('CompositeMutation'), 'setDone', { id: 't1', done: true }, { optimistic: { board: 'a', serial: 7, done: true } });
    try {
      await until(() => expect(text()).toBe('t1:x t2:o'));
    } finally {
      valid.release();
      await right;
    }
    await until(() => expect(plain(client)).toBe(true));
    await until(() => expect(text()).toBe('t1:x t2:o'));
  });

  // A mutation answered with neither data nor errors (`{ "data": null }`) failed: its
  // optimistic value is taken back, then the call rejects with a CombinedError. Data with
  // the field null is an answer.
  describe('a mutation answered with neither data nor errors', () => {
    const caches = [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const;
    const archiveMutation: OperationArtifact = {
      kind: 'mutation',
      name: 'ArchiveMutation',
      id: 'ArchiveMutation',
      document: 'mutation ArchiveMutation($id: ID!) { archive(id: $id) }',
      typenames: [],
      optimistic: { typed: { Todo: { keys: { Todo: ['id'] } } }, keys: {} },
    } as OperationArtifact;
    const setAllMutation = mutation('SetAllMutation', 'mutation SetAllMutation($done: Boolean!) { setAll(done: $done) { __typename id done } }');
    const useAction = (bindings as unknown as { useAction(fn: () => Promise<unknown>): [() => Promise<unknown>, boolean, Error | undefined] }).useAction;
    let act: (() => Promise<unknown>) | undefined;
    function Action({ run }: { run: (mutate: Mutate) => Promise<unknown> }) {
      const mutate = startMutation();
      const [action, pending, error] = useAction(() => run(mutate));
      act = action;
      return h('p', null, pending ? 'pending' : error ? `failed: ${error.constructor.name}` : 'idle');
    }

    const calls = {
      'an object (startMutation)': (mutate: Mutate) => mutate(toggleMutation, 'toggleTodo', { id: 't1' }, { optimistic: { id: 't1', done: true }, refetch: false }),
      'a scalar with a typed patch (connect(client).mutation)': (_mutate: Mutate, client: Client) =>
        connect(client).mutation(archiveMutation, 'archive', { id: 't1' }, { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false } as never),
      'a list (startMutation)': (mutate: Mutate) => mutate(setAllMutation, 'setAll', { done: true }, { refetch: false }),
    } as const;
    for (const [cacheName, exchange] of caches) {
      for (const [what, call] of Object.entries(calls)) {
        it(`${cacheName}: ${what} is taken back, then rejects with a CombinedError`, async () => {
          const server = createServer();
          const answer = gate();
          server.hold = ({ operation }) => (/Mutation$/.test(operation) && operation !== 'TodosQuery' ? answer.promise : undefined);
          server.empty = ({ operation }) => operation !== 'TodosQuery';
          const client = start(server.client(exchange()), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
          await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
          const queries = server.requests.length;
          const settled = (call as (mutate: Mutate, client: Client) => Promise<unknown>)(seen.mutate, client).then(
            (value) => ({ value }),
            (error: unknown) => ({ error, overlays: overlayCount(client) }),
          );
          if (what !== 'a list (startMutation)') await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
          answer.release();
          const result = await settled;
          // Taken back when it rejects; the screen follows at its next render.
          expect(result).toMatchObject({ overlays: 0 });
          await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
          expect((result as { error: unknown }).error).toBeInstanceOf(CombinedError);
          expect(((result as { error: Error }).error).message).toContain('neither data nor errors');
          await until(() => expect(server.requests.length).toBe(queries + 1));
          await sleep(30);
          // A failure changed nothing on the server: nothing is asked again.
          expect(server.requests.length).toBe(queries + 1);
          expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o');
        });
      }

      it(`${cacheName}: useAction reports it as the action's error, after the value is taken back`, async () => {
        const server = createServer();
        server.empty = ({ operation }) => operation === 'ToggleMutation';
        start(server.client(exchange()), h(Todos, { key: 'todos' }), h(Action, { key: 'action', run: (mutate: Mutate) => mutate(toggleMutation, 'toggleTodo', { id: 't1' }, { optimistic: { id: 't1', done: true }, refetch: false }) }));
        await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:oidle'));
        void act!().catch(() => {});
        await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:ofailed: CombinedError'));
      });

      it(`${cacheName}: a nullable object answered null is a success`, async () => {
        const server = createServer();
        const client = start(server.client(exchange()), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
        await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
        expect(await seen.mutate(toggleMutation, 'toggleTodo', { id: 'none' }, { refetch: false })).toBeNull();
        expect(overlayCount(client)).toBe(0);
      });
    }
  });

  // Two edits of one object, answered in the other order than they were made: once both
  // have answered, what is shown is the server's last word and no overlay is left. With
  // a refetch it is what the refetch reads; with `refetch: false` nothing tells which order
  // the server ran them in, and the last edit's value stays (its result, over the cache,
  // while a view shows it): an earlier call's late answer does not show over it.
  describe('two overlapping edits of one object, answered in reverse', () => {
    const setDone: OperationArtifact = { ...setDoneMutation, entities: { Todo: { keys: ['id'], fields: ['done'] } } };
    const caches = [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const;
    for (const [cacheName, exchange] of caches) {
      for (const [refetchName, refetchOption] of [['refetch: false', false], ['the default refetch', undefined], ["refetch: ['Todo']", ['Todo']]] as const) {
        for (const order of ['in the order they were made', 'in reverse'] as const) {
          it(`shows the server's last word, or the last edit's without a refetch (${cacheName}, ${refetchName}, the server runs them ${order})`, async () => {
            const server = createServer();
            const answers = [gate(), gate()];
            const second = gate();
            // The first edit (done) waits for the second (not done) to run when the server
            // runs them in reverse.
            server.arrive = ({ operation, variables }) => {
              if (operation !== 'SetDoneMutation' || order === 'in the order they were made') return undefined;
              if (variables.done) return second.promise;
              setTimeout(second.release, 0);
              return undefined;
            };
            server.hold = ({ operation, variables }) => (operation === 'SetDoneMutation' ? answers[variables.done ? 0 : 1]!.promise : undefined);
            // With afterCacheExchange(), as an app is told to: the overlay tells a request's answer from the cache
            // reading the query again (Graphcache, after the late answer of the first edit), which is no newer.
            const client = start(server.client(exchange(), afterCacheExchange()), h(Todos, { key: 'todos' }), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
            await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:ot1:o t2:o'));
            const edit = (done: boolean) =>
              seen.mutate(setDone, 'setDone', { id: 't1', done }, { optimistic: { id: 't1', done }, ...(refetchOption === undefined ? {} : { refetch: refetchOption }) });
            const replies = [edit(true)];
            await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:ot1:x t2:o'));
            replies.push(edit(false));
            try {
              await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:ot1:o t2:o'));
              await until(() => expect(server.ran).toHaveLength(2));
              answers[1]!.release();
              await replies[1];
              answers[0]!.release();
              await replies[0];
              const last = server.todos[0]!.done;
              expect(last).toBe(order === 'in reverse');
              // Without a refetch: the last edit's (not done), whichever answer arrived last.
              const shown = refetchOption === false ? false : last;
              const mark = shown ? 'x' : 'o';
              // With nothing refetched, the last edit's overlay shows its value while a view shows it: Graphcache has
              // the first edit's result (it answered last), and data from before that answer does not let it go.
              const overlays = refetchOption === false ? 1 : 0;
              const settled = { text: `t1:${mark} t2:o t3:o t4:o t5:ot1:${mark} t2:o`, overlays };
              await until(() => expect({ text: text(), overlays: overlayCount(client) }).toEqual(settled), 1000);
              await sleep(50);
              expect({ text: text(), overlays: overlayCount(client) }).toEqual(settled);
            } finally {
              for (const { release } of [...answers, second]) release();
              await Promise.allSettled(replies);
            }
          });
        }
      }
    }
  });

  // What a feed shows, kept pages included (`keepPrevious`, a refresh), is the server's
  // pages with the overlays pending now: one that is taken back leaves them too.
  describe('a feed keeping its pages on screen', () => {
    const caches = [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const;
    const strict = (tree: unknown) => (view.StrictMode ? h(view.StrictMode, null, tree) : tree);
    const addTodo: OperationArtifact = {
      ...mutation('AddTodoMutation', 'mutation AddTodoMutation($text: String!) { addTodo(text: $text) { __typename id done } }'),
      entities: { Todo: { keys: ['id'], fields: ['done'] } },
    };
    const deleteTodo: OperationArtifact = {
      ...mutation('DeleteTodoMutation', 'mutation DeleteTodoMutation($id: ID!) { deleteTodo(id: $id) }'),
      typenames: [],
      entities: { Todo: { keys: ['id'], fields: [] } },
    };
    const ids = (feed: Pages<Connection>) => feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.id));
    const isStale = bindings.isStale as (target: unknown) => boolean;

    let kept: Pages<Connection> | undefined;
    function Kept({ first }: { first: number }) {
      const feed = startPagesWith<Connection>(
        feedQuery,
        (after = null) => [{ first, after }, after],
        (data) => (data as { todoPages: Connection }).todoPages,
        (page) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : null),
        { keepPrevious: true },
      );
      kept = feed;
      return h('p', null, `${ids(feed).join(',')}${isStale(feed) ? ' (stale)' : ''}`);
    }
    const keptApp = (client: Client, first: number) => strict(app(client, [h(Kept, { key: 'kept', first }), h(Mutator, { key: 'mutator' })]));

    // A page function that returns an object holding the list: an insert, a remove from
    // the feed and an optimistic value show in it as in the list itself.
    let wrapped: Pages<{ list: Connection }> | undefined;
    function Wrapped() {
      const feed = startPages<{ list: Connection }>(
        { ...feedQuery, keys: { Todo: ['id'] } },
        (after = null) => [{ first: 2, after }, after],
        (data) => ({ list: (data as { todoPages: Connection }).todoPages }),
        (page) => ((page as { list: Connection }).list.pageInfo.hasNextPage ? (page as { list: Connection }).list.pageInfo.endCursor : null),
      );
      wrapped = feed;
      return h('p', null, show(feed.pages.flatMap((page) => page.list.edges.map((edge) => edge.node))));
    }
    for (const [cacheName, exchange] of caches) {
      it(`${cacheName}: an insert, a remove and an optimistic value show in a feed whose pages are { list }`, async () => {
        const server = createServer();
        const answers = gate();
        server.hold = ({ operation }) => (operation.endsWith('Mutation') ? answers.promise : undefined);
        const client = server.client(exchange());
        const setDone: OperationArtifact = { ...setDoneMutation, entities: { Todo: { keys: ['id'], fields: ['done'] } } };
        const id = temporaryId();
        const calls: Promise<unknown>[] = [];
        try {
          view.render(strict(app(client, [h(Wrapped, { key: 'wrapped' }), h(Mutator, { key: 'mutator' })])));
          await until(() => expect(text()).toBe('t1:o t2:o'));
          calls.push(seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into: { feed: wrapped, type: 'Todo', edge: 'TodoEdge' }, value: { __typename: 'Todo', id, done: false } }, refetch: false }));
          calls.push(seen.mutate(deleteTodo, 'deleteTodo', { id: 't2' }, { remove: { from: { feed: wrapped, type: 'Todo', edge: 'TodoEdge' }, value: { __typename: 'Todo', id: 't2' } }, refetch: false }));
          calls.push(seen.mutate(setDone, 'setDone', { id: 't1', done: true }, { optimistic: { id: 't1', done: true }, refetch: false }));
          await until(() => expect(text()).toBe(`${id}:o t1:x`));
          answers.release();
          await Promise.all(calls);
          await until(() => expect(text()).toBe('t6:o t1:x'));
        } finally {
          answers.release();
          await Promise.allSettled(calls);
        }
      });
    }

    for (const [cacheName, exchange] of caches) {
      for (const outcome of ['fails', 'succeeds'] as const) {
        it(`${cacheName}: an insert that ${outcome} while new arguments load shows in the kept pages as it is now`, async () => {
          const server = createServer();
          const answer = gate();
          const next = gate();
          server.hold = ({ operation, variables }) => (operation === 'AddTodoMutation' ? answer.promise : variables.first === 2 ? next.promise : undefined);
          server.fail = ({ operation }) => outcome === 'fails' && operation === 'AddTodoMutation';
          const client = server.client(exchange());
          const id = temporaryId();
          try {
            view.render(keptApp(client, 1));
            await until(() => expect(text()).toBe('t1'));
            const added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into: { feed: kept, type: 'Todo', edge: 'TodoEdge' }, value: { __typename: 'Todo', id, done: false } } })
              .then(() => 'resolved', () => 'rejected');
            await until(() => expect(text()).toBe(`${id},t1`));
            view.render(keptApp(client, 2));
            await until(() => expect(text()).toBe(`${id},t1 (stale)`));
            answer.release();
            expect(await added).toBe(outcome === 'fails' ? 'rejected' : 'resolved');
            // Failed: gone from the kept pages. Confirmed: the server's object in its place.
            await until(() => expect(text()).toBe(outcome === 'fails' ? 't1 (stale)' : 't6,t1 (stale)'));
            if (outcome === 'fails') expect(overlayCount(client)).toBe(0);
            // Graphcache reads a query answered after a mutation that was in flight when the
            // query was sent as null data: that answer is asked again once the mutation settled.
            next.release();
            await until(() => expect(text()).toBe(outcome === 'fails' ? 't1,t2' : 't6,t1'));
          } finally {
            answer.release();
            next.release();
          }
        });
      }

      it(`${cacheName}: a remove that fails while new arguments load is taken back in the kept pages`, async () => {
        const server = createServer();
        const answer = gate();
        const next = gate();
        server.hold = ({ operation, variables }) => (operation === 'DeleteTodoMutation' ? answer.promise : variables.first === 3 ? next.promise : undefined);
        server.fail = ({ operation }) => operation === 'DeleteTodoMutation';
        const client = server.client(exchange());
        try {
          view.render(keptApp(client, 2));
          await until(() => expect(text()).toBe('t1,t2'));
          const removed = seen.mutate(deleteTodo, 'deleteTodo', { id: 't1' }, { remove: { __typename: 'Todo', id: 't1' } }).then(() => 'resolved', () => 'rejected');
          await until(() => expect(text()).toBe('t2'));
          view.render(keptApp(client, 3));
          await until(() => expect(text()).toBe('t2 (stale)'));
          answer.release();
          expect(await removed).toBe('rejected');
          await until(() => expect(text()).toBe('t1,t2 (stale)'));
          expect(overlayCount(client)).toBe(0);
          next.release();
          await until(() => expect(text()).toBe('t1,t2,t3'));
        } finally {
          answer.release();
          next.release();
        }
      });
    }
  });

  // Graphcache (9.0.3) answers a query whose request went out while a mutation returning
  // an object ran, and came back after it, with null data when it had the same field with
  // other arguments: such an answer is asked again once no mutation runs, and shows meanwhile
  // as loading, not as a failure. `refetch: false`: only that request brings the data.
  // docs/guide/mutations.md: a nested object written where a query has `null` shows there when it
  // has every field that query selects on it. Here the null is below an interface or union, where
  // the query's shapes go on by member: an item of a list of a union (a feed of mixed items,
  // `mentions|Team.lead`) and a link to a union (`todo.related|Team.lead`). The artifacts carry
  // what the compiler writes for these documents (`open`, `reads`, `nullable`).
  describe('a link set where the query has null, below an interface or union', () => {
    const caches = [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const;
    const mentionLeads: OperationArtifact = {
      ...query('LeadsQuery', 'query LeadsQuery { mentions(first: 10) { __typename ... on User { id name } ... on Team { id size lead { __typename id name } } } }'),
      typenames: ['Team', 'User'],
      open: ['[Team]', '[User]'],
      nullable: {
        'mentions|Team': { __typename: 0, id: 0, size: 0, lead: { __typename: 0, id: 0, name: 0 } },
        'mentions|Team.lead': { __typename: 0, id: 0, name: 0 },
        'mentions|User': { __typename: 0, id: 0, name: 0 },
      },
    };
    const relatedLead: OperationArtifact = {
      ...query('RelatedLeadQuery', 'query RelatedLeadQuery { todo(id: "t1") { __typename id related { __typename ... on User { id name } ... on Team { id size lead { __typename id name } } } } }'),
      typenames: ['Team', 'Todo', 'User'],
      reads: { Team: ['lead', 'size'], Todo: ['related'], User: ['name'] },
      nullable: {
        'todo.related': { '|Team': { __typename: 0, id: 0, size: 0, lead: { __typename: 0, id: 0, name: 0 } }, '|User': { __typename: 0, id: 0, name: 0 } },
        'todo.related|Team.lead': { __typename: 0, id: 0, name: 0 },
      },
    };
    const lead: OperationArtifact = {
      ...mutation('LeadMutation', 'mutation LeadMutation($team: ID!, $user: ID) { lead(team: $team, user: $user) { __typename id size lead { __typename id name } } }'),
      optimistic: { keys: { Team: ['id'] }, fields: { lead: { keys: { User: ['id'] } } } },
      typenames: ['Team', 'User'],
      entities: { Team: { keys: ['id'], fields: ['lead', 'size'] }, User: { keys: ['id'], fields: ['name'] } },
    };
    type Team = { __typename: string; size?: number; lead?: { name: string } | null };
    const ledBy = (team: Team) => (team.__typename === 'Team' ? `team of ${team.size} led by ${team.lead?.name ?? '-'}` : '');
    function Leads() {
      const { mentions } = startQuery(mentionLeads) as unknown as { mentions: Team[] };
      return h('p', null, mentions.map(ledBy).join(' '));
    }
    function RelatedLead() {
      const { todo } = startQuery(relatedLead) as unknown as { todo: { related: Team } };
      return h('p', null, ledBy(todo.related));
    }
    const team = () => ({ __typename: 'Team', id: 'g1', size: 3, lead: null });
    const places = [
      ['an item of a list of a union', h(Leads, { key: 'leads' }), (server: ReturnType<typeof createServer>) => void (server.mentions = [team()])],
      ['a link to a union', h(RelatedLead, { key: 'related' }), (server: ReturnType<typeof createServer>) => void (server.mentions = [(server.todos[0]!.related = team())])],
    ] as const;
    for (const [cacheName, exchange] of caches) {
      for (const [place, view, fill] of places) {
        it(`${cacheName}, ${place}: an optimistic value's link shows at once`, async () => {
          const server = createServer();
          fill(server);
          const answer = gate();
          server.hold = ({ operation }) => (operation === 'LeadMutation' ? answer.promise : undefined);
          start(server.client(exchange()), view, h(Mutator, { key: 'mutator' }));
          await until(() => expect(text()).toBe('team of 3 led by -'));
          const done = seen.mutate(lead, 'lead', { team: 'g1', user: 'u1' }, { optimistic: { id: 'g1', lead: { id: 'u1', name: 'optimistic' } } });
          try {
            await until(() => expect(text()).toBe('team of 3 led by optimistic'));
          } finally {
            answer.release();
            await done;
          }
          await until(() => expect(text()).toBe('team of 3 led by confirmed'));
        });

        it(`${cacheName}, ${place}: the result's link shows with refetch: false, and nothing is asked again`, async () => {
          const server = createServer();
          fill(server);
          start(server.client(exchange()), view, h(Mutator, { key: 'mutator' }));
          await until(() => expect(text()).toBe('team of 3 led by -'));
          const from = server.requests.length;
          await seen.mutate(lead, 'lead', { team: 'g1', user: 'u1' }, { refetch: false });
          await until(() => expect(text()).toBe('team of 3 led by confirmed'));
          await sleep(30);
          expect(server.requests.slice(from).map((request) => request.operation)).toEqual(['LeadMutation']);
        });
      }

      // Not below a union: the query's shape is known before any overlay (a view that rendered
      // before the mutation passed its shapes to nothing), and the result alone writes the link.
      it(`${cacheName}, a link of an object: the result's link set over null shows with refetch: false`, async () => {
        const server = createServer();
        const authorQuery: OperationArtifact = {
          ...query('AuthorQuery', 'query AuthorQuery { todo(id: "t1") { __typename id author { __typename id name } } }'),
          typenames: ['Todo', 'User'],
          reads: { Todo: ['author'], User: ['name'] },
          nullable: { 'todo.author': { __typename: 0, id: 0, name: 0 } },
        };
        const assign: OperationArtifact = {
          ...mutation('AssignMutation', 'mutation AssignMutation($id: ID!, $author: ID) { assign(id: $id, author: $author) { __typename id author { __typename id name } } }'),
          typenames: ['Todo', 'User'],
          entities: { Todo: { keys: ['id'], fields: ['author'] }, User: { keys: ['id'], fields: ['name'] } },
        };
        function Author() {
          return h('p', null, startQuery(authorQuery).todo!.author?.name ?? 'unassigned');
        }
        start(server.client(exchange()), h(Author, { key: 'author' }), h(Mutator, { key: 'mutator' }));
        await until(() => expect(text()).toBe('unassigned'));
        const from = server.requests.length;
        await seen.mutate(assign, 'assign', { id: 't1', author: 'u1' }, { refetch: false });
        await until(() => expect(text()).toBe('confirmed'));
        await sleep(30);
        expect(server.requests.slice(from).map((request) => request.operation)).toEqual(['AssignMutation']);
      });

      // The refetch rule: the result carries every field the query selects where it had null, so
      // the patch shows what a request would bring (a list of Team is asked again by its own rule).
      it(`${cacheName}, a link to a union: the result's link set over null is patched, not asked again`, async () => {
        const server = createServer();
        places[1][2](server);
        start(server.client(exchange()), places[1][1], h(Mutator, { key: 'mutator' }));
        await until(() => expect(text()).toBe('team of 3 led by -'));
        const from = server.requests.length;
        await seen.mutate(lead, 'lead', { team: 'g1', user: 'u1' });
        await until(() => expect(text()).toBe('team of 3 led by confirmed'));
        await sleep(30);
        expect(server.requests.slice(from).map((request) => request.operation)).toEqual(['LeadMutation']);
      });
    }
  });

  // `createTodo { todo errors }`: a create the server refuses answers `todo: null`. Nothing was
  // inserted: the value leaves the list and the list is not asked (the compiler names where the
  // result has the object, `inserted`).
  describe('an insert whose result has null in place of the object', () => {
    const caches = [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const;
    const create: OperationArtifact = {
      ...mutation('CreateMutation', 'mutation CreateMutation($text: String!) { createTodo(text: $text) { __typename errors todo { __typename id done } } }', false),
      typenames: ['CreatePayload', 'Todo'],
      entities: { Todo: { keys: ['id'], fields: ['done'] } },
      inserted: { Todo: [['createTodo', 'todo']] },
    };
    for (const [cacheName, exchange] of caches) {
      for (const refetch of [undefined, false] as const) {
        const options = refetch === undefined ? 'the default refetch' : 'refetch: false';
        it(`${cacheName}, ${options}: refused, it inserts nothing and asks nothing`, async () => {
          const server = createServer();
          const answer = gate();
          server.hold = ({ operation }) => (operation === 'CreateMutation' ? answer.promise : undefined);
          start(server.client(exchange()), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
          await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
          const from = server.requests.length;
          const id = temporaryId();
          const done = seen.mutate(create, 'createTodo', { text: ' ' }, { insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false } }, ...(refetch === false ? { refetch } : {}) });
          try {
            await until(() => expect(text()).toBe(`${id}:o t1:o t2:o t3:o t4:o t5:o`));
          } finally {
            answer.release();
          }
          expect(await done).toEqual({ __typename: 'CreatePayload', errors: ['text is empty'], todo: null });
          await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
          await sleep(30);
          expect(server.requests.slice(from).map((request) => request.operation)).toEqual(['CreateMutation']);
        });

        // Made: the default asks the list to confirm the row; refetch: false leaves it at the start,
        // the payload's todo in the value's place (the list is next asked by a refetch, a poll, ...).
        it(`${cacheName}, ${options}: made, its object takes the value's place and the list is ${refetch === false ? 'not asked' : 'asked'}`, async () => {
          const server = createServer();
          start(server.client(exchange()), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
          await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
          const from = server.requests.length;
          await seen.mutate(create, 'createTodo', { text: 'new' }, { insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id: temporaryId(), done: false } }, ...(refetch === false ? { refetch } : {}) });
          await until(() => expect(text()).toBe('t6:o t1:o t2:o t3:o t4:o t5:o'));
          if (refetch === false) {
            await sleep(30);
            expect(server.requests.slice(from).map((request) => request.operation)).toEqual(['CreateMutation']);
          } else await until(() => expect(server.requests.slice(from).map((request) => request.operation)).toEqual(['CreateMutation', 'TodosQuery']));
        });
      }
    }
  });

  // A reply names its author by key (`author { id }`); a feed shows the authors of its items.
  // Where the feed holds that user already, no link of it moved: its pages are not asked.
  describe('a result that names by key an object a feed shows', () => {
    const authoredPages: OperationArtifact = {
      ...query(
        'Authored_feedPagesQuery',
        'query Authored_feedPagesQuery($first: Int!, $after: String) { todoPages(first: $first, after: $after) { __typename ' +
          'edges { __typename cursor node { __typename id text author { __typename id name } } } pageInfo { __typename hasNextPage endCursor } } }',
      ),
      typenames: ['PageInfo', 'Todo', 'TodoConnection', 'TodoEdge', 'User'],
      open: ['[Todo]', 'User from Todo'],
      reads: { Todo: ['author', 'text'], User: ['name'] },
    };
    const comment: OperationArtifact = {
      ...mutation('CommentMutation', 'mutation CommentMutation($todo: ID!, $body: String!, $author: ID!) { comment(todo: $todo, body: $body, author: $author) { __typename id body author { __typename id } } }', false),
      typenames: ['Comment', 'User'],
      entities: { Comment: { keys: ['id'], fields: ['author', 'body'] }, User: { keys: ['id'], fields: [] } },
    };
    type Authored = { edges: { node: { id: string; author: { name: string } | null } }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
    let authored: Pages<Authored> | undefined;
    function Feed() {
      const feed = startPages<Authored>(
        authoredPages,
        (after = null) => [{ first: 2, after }, after],
        (data) => (data as { todoPages: Authored }).todoPages,
        (page) => ((page as Authored).pageInfo.hasNextPage ? (page as Authored).pageInfo.endCursor : null),
      );
      authored = feed;
      return h('p', null, feed.pages.flatMap((page) => page.edges.map((edge) => `${edge.node.id}:${edge.node.author?.name ?? '-'}`)).join(' '));
    }
    /** Three loaded pages (t1 t2, t3 t4, t5), the todos by u1 and u2 in turn. */
    const threePages = async (server: ReturnType<typeof createServer>) => {
      server.todos.forEach((todo, index) => (todo.author = { id: `u${(index % 2) + 1}`, name: `user u${(index % 2) + 1}` }));
      const client = server.client(cacheExchange);
      const log = requestLog(client);
      start(client, h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('t1:user u1 t2:user u2'));
      await authored!.loadMore();
      await authored!.loadMore();
      await until(() => expect(text()).toBe('t1:user u1 t2:user u2 t3:user u1 t4:user u2 t5:user u1'));
      log.clear();
      return { log, from: server.requests.length };
    };

    it('sends the mutation and nothing else where it names a user the feed shows', async () => {
      const server = createServer();
      const { log, from } = await threePages(server);
      // u2 is the author of t2 and t4 only: on the first and second page, not the third.
      await seen.mutate(comment, 'comment', { todo: 't1', body: 'Agreed', author: 'u2' });
      await sleep(30);
      expect(server.requests.slice(from).map((request) => request.operation)).toEqual(['CommentMutation']);
      const mutation = log.find((entry) => entry.kind === 'mutation')!;
      expect(mutation.skipped?.map((entry) => `${entry.variables.after ?? null} ${entry.rule}`)).toEqual([
        'null holds the User the result names',
        't2 holds the User the result names',
        't4 holds the User the result names',
      ]);
      log.stop();
    });

    it('asks every page where it names a user the feed does not show: one of its links can point there now', async () => {
      const server = createServer();
      const { log, from } = await threePages(server);
      await seen.mutate(comment, 'comment', { todo: 't1', body: 'Agreed', author: 'u9' });
      await until(() => expect(server.requests.slice(from)).toHaveLength(4));
      await sleep(30);
      expect(server.requests.slice(from).map((request) => request.operation)).toEqual(['CommentMutation', ...Array(3).fill('Authored_feedPagesQuery')]);
      expect(new Set(log.filter((entry) => entry.reason === 'mutation').map((entry) => entry.cause?.rule))).toEqual(new Set(['link to User from Todo (User only named by the result)']));
      log.stop();
    });
  });

  describe('a query sent while a mutation runs', () => {
    const caches = [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const;
    const strict = (tree: unknown) => (view.StrictMode ? h(view.StrictMode, null, tree) : tree);
    const addTodo: OperationArtifact = {
      ...mutation('AddTodoMutation', 'mutation AddTodoMutation($text: String!) { addTodo(text: $text) { __typename id done } }'),
      entities: { Todo: { keys: ['id'], fields: ['done'] } },
    };
    function Limited({ limit }: { limit: number }) {
      return h('p', null, show(startQuery(todosQuery, { limit }).todos));
    }
    function Paged({ first }: { first: number }) {
      const feed = startPages<Connection>(
        feedQuery,
        (after = null) => [{ first, after }, after],
        (data) => (data as { todoPages: Connection }).todoPages,
        (page) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : null),
      );
      return h('p', null, show(feed.pages.flatMap((page) => page.edges.map((edge) => edge.node))));
    }
    const shapes = [
      ['a query', (size: number) => h(Limited, { key: 'view', limit: size }), 'limit'],
      ['a feed', (size: number) => h(Paged, { key: 'view', first: size }), 'first'],
    ] as const;
    // `raw`: the app sends the mutation past tactiql (`client.mutation`): it runs all the same.
    // `abandoned`: another one it sent before is let go of before its answer: it runs no more
    // (urql tears no mutation down, and drops its answer).
    const ways = [[false, false], [true, false], [true, true]] as const;
    for (const [cacheName, exchange] of caches) {
      for (const [shape, viewOf, size] of shapes) for (const [raw, abandoned] of ways) {
        it(`${cacheName}: ${shape} answered after the mutation${raw ? ' (client.mutation)' : ''}${abandoned ? ', another let go of' : ''} shows the server's data`, async () => {
          const server = createServer();
          const answer = gate();
          const next = gate();
          const never = gate();
          server.hold = ({ operation, variables }) => (variables.text === 'abandoned' ? never.promise : operation === 'AddTodoMutation' ? answer.promise : variables[size] === 2 ? next.promise : undefined);
          const client = server.client(exchange());
          const render = (count: number) => view.render(strict(app(client, [viewOf(count), h(Mutator, { key: 'mutator' })])));
          const log = requestLog(client);
          let added: Promise<unknown> | undefined;
          try {
            render(1);
            await until(() => expect(text()).toBe('t1:o'));
            if (abandoned) {
              const sent = server.requests.length;
              const letGo = client.mutation(addTodo.document!, { text: 'abandoned' }).subscribe(() => {});
              await until(() => expect(server.requests.length).toBe(sent + 1));
              letGo.unsubscribe();
              never.release();
              await sleep(20);
            }
            added = raw ? client.mutation(addTodo.document!, { text: 'new' }).toPromise() : seen.mutate(addTodo, 'addTodo', { text: 'new' }, { refetch: false });
            render(2);
            // React keeps the suspended tree in the document, hidden.
            await until(() => expect(text()).toMatch(/Loading$/));
            answer.release();
            await added;
            next.release();
            // The one let go of ran on the server: its row is first but one.
            const shown = abandoned ? 't7:o t6:o' : 't6:o t1:o';
            await until(() => expect(text()).toBe(shown));
            await sleep(30);
            expect(text()).toBe(shown);
            // Asked again once at most, and only where Graphcache lost the answer. Graphcache
            // asks for the same request at that moment too, and urql sends one of the two (the
            // later replaces the earlier in its queue): the request that goes out keeps the
            // reason it was asked again for, whichever operation carries it (request-tags.test.ts
            // pins that). Under React's Suspense the remounted hook sends the query's request
            // again too: sent before the one asked again, urql drops that one (one is in
            // flight), which depends on when React renders.
            const lines = log.lines.join('\n');
            // An entry for every request the server saw: `network`, `failed` when Graphcache's
            // answer had no data, or `cancelled` when urql let go of it after it went out (the
            // view that read it went away); and no answer from the network without a request.
            const queries = server.requests.filter((request) => request.operation !== 'AddTodoMutation').length;
            const sent = log.filter((entry) => (entry.outcome === 'network' || entry.outcome === 'failed') && entry.kind !== 'mutation');
            expect(sent.length, lines).toBeLessThanOrEqual(queries);
            expect(sent.length + log.filter((entry) => entry.outcome === 'cancelled' && entry.kind !== 'mutation').length, lines).toBeGreaterThanOrEqual(queries);
            // Every request the log shows has an outcome once the screen settled: one urql let go
            // of (the view that read it went away) is `cancelled`, whichever operation it went out under.
            expect(log.filter((entry) => entry.kind !== 'mutation' && !entry.outcome).map(lineOf), lines).toEqual([]);
            const again = sent.filter((entry) => entry.reason === 'stale' && (entry.cause as { name: string }).name === 'empty');
            if (cacheName !== 'Graphcache') expect(again.length, lines).toBe(0);
            // Graphcache saw the one let go of answered: whether it loses an answer depends on when.
            else if (abandoned) expect(again.length, lines).toBeLessThanOrEqual(1);
            else if (shape === 'a feed') expect(again.map(lineOf), lines).toEqual([expect.stringMatching(/^page Feed_feedPagesQuery \(stale: empty\) after \d+$/)]);
            else if (view.react) expect(again.map(lineOf), lines).toEqual(again.length ? [expect.stringMatching(/^query TodosQuery \(stale: empty\) after \d+$/)] : []);
            else expect(again.map(lineOf), lines).toEqual([expect.stringMatching(/^query TodosQuery \(stale: empty\) after \d+$/)]);
          } finally {
            log.stop();
            answer.release();
            next.release();
            await added?.catch(() => {});
          }
        });
      }
    }

    // A request sent while a mutation ran and let go of before its answer (the view went
    // away: urql drops the answer) leaves nothing behind: an answer without data much later,
    // no mutation running, is that request's own answer and fails at once.
    for (const [cacheName, exchange] of caches) {
      it(`${cacheName}: a page let go of while a mutation ran is not asked again when it later answers without data`, async () => {
        const server = createServer();
        const answer = gate();
        const next = gate();
        server.hold = ({ operation, variables }) => (operation === 'AddTodoMutation' ? answer.promise : variables.after === 't1' ? next.promise : undefined);
        const client = server.client(exchange());
        let feed: Pages<Connection> | undefined;
        function Listed() {
          feed = startPages<Connection>(
            feedQuery,
            (after = null) => [{ first: 1, after }, after],
            (data) => (data as { todoPages: Connection }).todoPages,
            (page) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : null),
          );
          return h('p', null, `${show(feed.pages.flatMap((page) => page.edges.map((edge) => edge.node)))}${feed.error ? ' !' : ''}`);
        }
        const render = (children: unknown[]) => view.render(strict(app(client, children)));
        const pageTwo = () => server.requests.filter((request) => request.variables.after === 't1').length;
        let added: Promise<unknown> | undefined;
        try {
          render([h(Listed, { key: 'view' }), h(Mutator, { key: 'mutator' })]);
          await until(() => expect(text()).toBe('t1:o'));
          added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, { refetch: false });
          void feed!.loadMore().catch(() => {});
          await until(() => expect(pageTwo()).toBe(1));
          render([h(Mutator, { key: 'mutator' })]);
          await sleep(30);
          answer.release();
          await added;
          next.release();
          await sleep(30);
          // The list as it was: page two is the one let go of again.
          server.todos.shift();
          server.hold = () => undefined;
          render([h(Listed, { key: 'view' }), h(Mutator, { key: 'mutator' })]);
          await until(() => expect(text()).toBe('t1:o'));
          server.empty = (request) => request.variables.after === 't1';
          const log = requestLog(client);
          await feed!.loadMore().catch(() => {});
          await sleep(50);
          log.stop();
          // Page two's requests may be asked again by the feed's own rules (page one changed
          // since the mutation): not as an empty answer of Graphcache's.
          expect(log.filter((entry) => entry.reason === 'stale' && entry.cause?.name === 'empty').map(lineOf), log.lines.join('\n')).toEqual([]);
        } finally {
          answer.release();
          next.release();
          await added?.catch(() => {});
        }
      });
    }

    // Graphcache hands a network answer to the newest operation of its key: here the read
    // of the cache by a second reader of the feed that mounts while the request asked again
    // is on its way. The log still gives that request the network's answer.
    it("Graphcache: a reader of a feed that mounts while its request asked again is on its way: the log names that request's answer", async () => {
      const server = createServer();
      const answer = gate();
      const next = gate();
      const again = gate();
      server.hold = ({ operation, variables, after }) =>
        operation === 'AddTodoMutation' ? answer.promise : variables.first === 2 ? (after === 0 ? next.promise : again.promise) : undefined;
      const client = server.client(graphcache());
      const render = (count: number, readers = 1) =>
        view.render(strict(app(client, [...Array.from({ length: readers }, (_, index) => h(Paged, { key: `view${index}`, first: count })), h(Mutator, { key: 'mutator' })])));
      const log = requestLog(client);
      let added: Promise<unknown> | undefined;
      try {
        render(1);
        await until(() => expect(text()).toBe('t1:o'));
        added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, { refetch: false });
        render(2);
        await until(() => expect(server.requests.some(({ variables, after }) => variables.first === 2 && after === 0)).toBe(true));
        answer.release();
        await added;
        next.release();
        // The empty answer is asked again; while that request is held, a second reader mounts.
        await until(() => expect(server.requests.some(({ variables, after }) => variables.first === 2 && after === 1)).toBe(true));
        const asked = log.find((entry) => entry.reason === 'stale' && (entry.cause as { name: string }).name === 'empty')!;
        client.readQuery(toDocument(feedQuery), { first: 2, after: null }, { requestPolicy: 'cache-only' });
        again.release();
        await until(() => expect(text()).toBe('t6:o t1:o'));
        const pageTwo = log.filter((entry) => entry.variables.first === 2);
        expect(asked.outcome).toBe('network');
        expect(pageTwo.filter((entry) => !entry.outcome).map(lineOf)).toEqual([]);
        // The request that came back empty, and the one asked again.
        expect(pageTwo.filter((entry) => entry.outcome === 'network' || entry.outcome === 'failed').length).toBe(2);
        // What the cache asks again names the entry it repeats: an earlier one of the same request.
        for (const entry of log) {
          for (const [, id] of entry.detail?.matchAll(/asks #(\d+) again/g) ?? []) {
            const repeated = log.find((each) => each.id === Number(id));
            expect(repeated?.id).toBeLessThan(entry.id);
            expect(repeated?.variables).toEqual(entry.variables);
          }
        }
      } finally {
        log.stop();
        answer.release();
        next.release();
        again.release();
        await added?.catch(() => {});
      }
    });
  });

  // Pages that overlap (the list moved between their requests) show each object once,
  // judged on the server's pages: an insert does not make the overlap look like a page
  // asked for with one more item than it shows.
  describe('an insert into pages that overlap', () => {
    const caches = [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const;
    const strict = (tree: unknown) => (view.StrictMode ? h(view.StrictMode, null, tree) : tree);
    const listQuery: OperationArtifact = {
      ...query('OverlapListQuery', 'query OverlapListQuery($offset: Int!) { todoList(offset: $offset, limit: 2) { __typename id done } }'),
      keys: { Todo: ['id'] },
    };
    const addTodo: OperationArtifact = {
      ...mutation('OverlapAddMutation', 'mutation OverlapAddMutation($text: String!) { addTodo(text: $text) { __typename id done } }'),
      entities: { Todo: { keys: ['id'], fields: ['done'] } },
    };
    let list: Pages<Todo[]> | undefined;
    function List() {
      const feed = startPages<Todo[]>(
        listQuery,
        (offset = 0) => [{ offset }, offset],
        (data) => (data as { todoList: Todo[] }).todoList,
        (_page, offset) => (offset === 0 ? 2 : null),
      );
      list = feed;
      return h('p', null, feed.pages.flat().map((todo) => todo.id).join(','));
    }

    for (const [cacheName, exchange] of caches) {
      for (const at of ['start', 'end'] as const) {
        it(`${cacheName}: an insert at the ${at} shows with each server object once while the overlap is asked for again`, async () => {
          const answer = gate();
          const refreshing = gate();
          let requests = 0;
          // A row moved between the two pages: [t1, t2] then [t2, t3]. Neither asks for one more than it shows.
          const fetch = async (_url: unknown, init?: { body?: unknown }) => {
            const { operationName, variables } = JSON.parse(String(init?.body)) as { operationName: string; variables: { offset: number } };
            if (operationName === addTodo.name) {
              await answer.promise;
              return Response.json({ errors: [{ message: 'Rejected' }] });
            }
            if (++requests > 2) await refreshing.promise;
            const ids = variables.offset === 0 ? ['t1', 't2'] : ['t2', 't3'];
            return Response.json({ data: { todoList: ids.map((id) => ({ __typename: 'Todo', id, done: false })) } });
          };
          const client = new Client({ url: 'http://localhost/graphql', exchanges: [exchange(), fetchExchange], fetch, preferGetMethod: false });
          const id = temporaryId();
          let added: Promise<unknown> | undefined;
          try {
            view.render(strict(app(client, [h(List, { key: 'list' }), h(Mutator, { key: 'mutator' })])));
            await until(() => expect(text()).toBe('t1,t2'));
            void list!.loadMore();
            await until(() => expect(text()).toBe('t1,t2,t3'));
            added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, {
              insert: { into: { feed: list, type: 'Todo' }, value: { __typename: 'Todo', id, done: false }, ...(at === 'end' ? { at } : {}) },
            }).catch((error: unknown) => error);
            const during = at === 'start' ? `${id},t1,t2,t3` : `t1,t2,t3,${id}`;
            await until(() => expect(text()).toBe(during));
            await sleep(20);
            expect(text()).toBe(during);
          } finally {
            answer.release();
            refreshing.release();
            await added;
          }
        });
      }
    }
  });

  // The list an insert or a remove goes to is the one picked when the mutation is called:
  // the caller's feed changing its arguments meanwhile leaves it in the other readers of that list.
  describe('the list a mutation was called for', () => {
    const caches = [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const;
    const strict = (tree: unknown) => (view.StrictMode ? h(view.StrictMode, null, tree) : tree);
    const addTodo: OperationArtifact = {
      ...mutation('AddTodoMutation', 'mutation AddTodoMutation($text: String!) { addTodo(text: $text) { __typename id done } }'),
      entities: { Todo: { keys: ['id'], fields: ['done'] } },
    };
    const deleteTodo: OperationArtifact = {
      ...mutation('DeleteTodoMutation', 'mutation DeleteTodoMutation($id: ID!) { deleteTodo(id: $id) }'),
      typenames: [],
      entities: { Todo: { keys: ['id'], fields: [] } },
    };
    const feeds: Record<string, Pages<Connection>> = {};
    function Reader({ name, first }: { name: string; first: number }) {
      const feed = startPages<Connection>(
        feedQuery,
        (after = null) => [{ first, after }, after],
        (data) => (data as { todoPages: Connection }).todoPages,
        (page) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : null),
      );
      feeds[name] = feed;
      return h('p', null, `${name}: ${feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.id)).join(',')}; `);
    }
    const readers = (client: Client, first: number) =>
      strict(app(client, [h(Reader, { key: 'other', name: 'other', first: 2 }), h(Reader, { key: 'caller', name: 'caller', first }), h(Mutator, { key: 'mutator' })]));

    for (const [cacheName, exchange] of caches) {
      for (const change of ['an insert at the end', 'an insert at the start', 'a remove'] as const) {
        it(`${cacheName}: ${change} stays in the list it was called for when the caller's feed changes arguments`, async () => {
          const server = createServer();
          server.todos.splice(3);
          const answer = gate();
          server.arrive = ({ operation }) => (operation === 'AddTodoMutation' || operation === 'DeleteTodoMutation' ? answer.promise : undefined);
          const client = server.client(exchange());
          const id = temporaryId();
          let changed: Promise<unknown> | undefined;
          try {
            view.render(readers(client, 2));
            await until(() => expect(text()).toBe('other: t1,t2; caller: t1,t2; '));
            await Promise.all([feeds.caller!.loadMore(), feeds.other!.loadMore()]);
            await until(() => expect(text()).toBe('other: t1,t2,t3; caller: t1,t2,t3; '));
            const into = { feed: feeds.caller, type: 'Todo', edge: 'TodoEdge' };
            const value = { __typename: 'Todo', id, done: false };
            changed = (change === 'a remove'
              ? seen.mutate(deleteTodo, 'deleteTodo', { id: 't3' }, { remove: { from: into, value: { __typename: 'Todo', id: 't3' } } })
              : seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into, value, ...(change === 'an insert at the end' ? { at: 'end' } : {}) } })
            ).catch((error: unknown) => error);
            const during = change === 'a remove' ? 't1,t2' : change === 'an insert at the end' ? `t1,t2,t3,${id}` : `${id},t1,t2,t3`;
            await until(() => expect(text()).toBe(`other: ${during}; caller: ${during}; `));
            view.render(readers(client, 1));
            await until(() => expect(text()).toMatch(/caller: (?!t1,t2)/));
            await until(() => expect(text()).toMatch(new RegExp(`^other: ${during}; `)));
            await sleep(30);
            // The other reader still shows the list the mutation was called for, with the change.
            expect(text()).toMatch(new RegExp(`^other: ${during}; `));
          } finally {
            answer.release();
            await changed;
          }
        });
      }
    }
  });
  it('inserts into and removes from a list whose items may be null, keeping the null items', async () => {
    const server = createServer();
    server.todos.splice(2);
    const answer = gate();
    server.hold = ({ operation }) => (operation.endsWith('Mutation') ? answer.promise : undefined);
    const maybe: OperationArtifact = {
      ...query('MaybeQuery', 'query MaybeQuery($limit: Int) { maybeTodos(limit: $limit) { __typename id done } }'),
      nullable: { maybeTodos: { __typename: 0, id: 0, done: 0 } },
    };
    const add: OperationArtifact = {
      ...mutation('AddMaybeMutation', 'mutation AddMaybeMutation($text: String!) { addTodo(text: $text) { __typename id done } }'),
      entities: { Todo: { keys: ['id'], fields: ['done'] } },
    };
    const remove: OperationArtifact = {
      ...mutation('DeleteMaybeMutation', 'mutation DeleteMaybeMutation($id: ID!) { deleteTodo(id: $id) }'),
      typenames: [],
      entities: { Todo: { keys: ['id'], fields: [] } },
    };
    function Maybe({ limit }: { limit: number }) {
      const data = startQuery(maybe, { limit }) as unknown as { maybeTodos: ({ id: string } | null)[] };
      return h('p', null, ['maybe:', ...data.maybeTodos.map((todo) => todo?.id ?? 'null')].join(' '));
    }
    start(server.client(), h(Maybe, { key: 'maybe', limit: run + 1 }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('maybe: t1 null t2'));
    const id = temporaryId();
    const calls = [
      seen.mutate(add, 'addTodo', { text: 'new' }, { insert: { into: { parent: null, key: 'maybeTodos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false } } }),
      seen.mutate(remove, 'deleteTodo', { id: 't2' }, { remove: { __typename: 'Todo', id: 't2' } }),
    ];
    try {
      await until(() => expect(text()).toBe(`maybe: ${id} t1 null`));
    } finally {
      answer.release();
      await Promise.allSettled(calls);
    }
    await until(() => expect(text()).toBe('maybe: t6 null t1'));
  });

  describe('an insert whose rows have a field of a union', () => {
    /**
     * What the compiler writes for `todos { related { ... on User { name } ... on Team { size } } links { ... } }`:
     * the shape of a list's item gives an object field of a union per member (`|User`), and a
     * list of a union under the item per member by path (`todos.links|User`).
     */
    const relatedQuery: OperationArtifact = {
      ...query(
        'RelatedQuery',
        'query RelatedQuery($limit: Int) { todos(limit: $limit) { __typename id related { __typename ... on User { id name } ... on Team { id size } } ' +
          'links { __typename ... on User { id name } ... on Team { id size } } } }',
      ),
      nullable: {
        todos: {
          __typename: 0,
          id: 0,
          related: { '|User': { __typename: 0, id: 0, name: 0 }, '|Team': { __typename: 0, id: 0, size: 0 } },
          links: 0,
        },
        'todos.links|User': { __typename: 0, id: 0, name: 0 },
        'todos.links|Team': { __typename: 0, id: 0, size: 0 },
      },
    };
    const addTodo: OperationArtifact = {
      ...mutation('AddRelatedMutation', 'mutation AddRelatedMutation($text: String!) { addTodo(text: $text) { __typename id done } }'),
      entities: { Todo: { keys: ['id'], fields: ['done'] } },
    };
    type Related = { __typename: 'User'; id: string; name: string } | { __typename: 'Team'; id: string; size: number } | null;
    const named = (related: Related) => (!related ? '-' : related.__typename === 'User' ? related.name : `team of ${related.size}`);
    function Related({ limit }: { limit: number }) {
      const data = startQuery(relatedQuery, { limit }) as unknown as { todos: { id: string; related: Related; links: Related[] }[] };
      return h('p', null, ['list:', ...data.todos.map((todo) => `${todo.id}:${named(todo.related)}[${todo.links.map(named).join(',')}]`)].join(' '));
    }
    const into = { parent: null, key: 'todos', type: 'Todo' };

    const cases = [
      { name: 'an empty list', rows: [] as Todo[], related: { __typename: 'User', id: 'u2', name: 'New user' }, links: [], shows: 'New user[]', before: '' },
      {
        name: 'a list whose only rows hold the other member',
        rows: [{ id: 't1', text: 'one', done: false, related: { __typename: 'Team', id: 'g1', size: 3 } }],
        related: { __typename: 'User', id: 'u2', name: 'New user' },
        links: [],
        shows: 'New user[]',
        before: 't1:team of 3[]',
      },
      { name: 'an empty list, the field given null', rows: [], related: null, links: [], shows: '-[]', before: '' },
      {
        name: 'an empty list, with a list of the union under the row',
        rows: [],
        related: null,
        links: [{ __typename: 'Team', id: 'g2', size: 2 }, { __typename: 'User', id: 'u3', name: 'Ann' }],
        shows: '-[team of 2,Ann]',
        before: '',
      },
    ];
    for (const { name, rows, related, links, shows, before } of cases) {
      it(`shows a complete row in ${name} while the mutation runs`, async () => {
        const server = createServer();
        server.todos = rows.map((row) => ({ ...row }));
        const answer = gate();
        server.hold = ({ operation }) => (operation === 'AddRelatedMutation' ? answer.promise : undefined);
        const limit = run + 1;
        const id = temporaryId();
        start(server.client(), h(Related, { key: 'related', limit }), h(Mutator, { key: 'mutator' }));
        await until(() => expect(text()).toBe(`list:${before ? ` ${before}` : ''}`));
        const done = seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into, value: { __typename: 'Todo', id, related, links } }, refetch: [] });
        try {
          await until(() => expect(text()).toBe(`list: ${id}:${shows}${before ? ` ${before}` : ''}`));
        } finally {
          answer.release();
          await done;
        }
        // The server's row: it has no related object of its own.
        await until(() => expect(text()).toBe(`list: t6:-[]${before ? ` ${before}` : ''}`));
      });
    }

    const mentionsQuery: OperationArtifact = {
      ...query('MentionsPagesQuery', 'query MentionsPagesQuery($first: Int) { mentions(first: $first) { __typename ... on User { id name } ... on Team { id size } } }'),
      nullable: { 'mentions|User': { __typename: 0, id: 0, name: 0 }, 'mentions|Team': { __typename: 0, id: 0, size: 0 } },
    };
    const removeTodo: OperationArtifact = {
      ...mutation('RemoveMentionMutation', 'mutation RemoveMentionMutation($id: ID!) { deleteTodo(id: $id) }'),
      typenames: [],
      entities: { User: { keys: ['id'], fields: [] }, Team: { keys: ['id'], fields: [] } },
    };
    const addMention: OperationArtifact = { ...addTodo, entities: { ...addTodo.entities, User: { keys: ['id'], fields: [] } } };
    let mentions: Pages<Related[]> | undefined;
    function Mentions() {
      mentions = startPages<Related[]>(mentionsQuery, (after = null) => [{ first: 10 }, after], (data) => (data as { mentions: Related[] }).mentions, () => undefined);
      return h('p', null, ['mentions:', ...mentions.pages.flat().map(named)].join(' '));
    }
    for (const rows of [[], [{ __typename: 'Team', id: 'g1', size: 3 }]]) {
      it(`inserts into and removes from a feed whose pages are a list of a union${rows.length ? ' of the other member' : ', empty'}`, async () => {
        const server = createServer();
        server.mentions = rows.map((row) => ({ ...row }));
        const answer = gate();
        server.hold = ({ operation }) => (operation.endsWith('Mutation') ? answer.promise : undefined);
        start(server.client(), h(Mentions, { key: 'mentions' }), h(Mutator, { key: 'mutator' }));
        const before = rows.length ? ' team of 3' : '';
        await until(() => expect(text()).toBe(`mentions:${before}`));
        const into = { feed: mentions, type: 'Related' };
        const calls = [
          seen.mutate(addMention, 'addTodo', { text: 'new' }, { insert: { into, value: { __typename: 'User', id: temporaryId(), name: 'Ann' } }, refetch: [] }),
          ...(rows.length ? [seen.mutate(removeTodo, 'deleteTodo', { id: 'g1' }, { remove: { from: into, value: { __typename: 'Team', id: 'g1' } }, refetch: false })] : []),
        ];
        try {
          await until(() => expect(text()).toBe('mentions: Ann'));
        } finally {
          answer.release();
          await Promise.allSettled(calls);
        }
      });
    }

    const relatedOne: OperationArtifact = {
      ...query('RelatedOneQuery', 'query RelatedOneQuery { todo(id: "t1") { __typename id related { __typename ... on User { id name } ... on Team { id size } } } }'),
      nullable: { 'todo.related': { '|User': { __typename: 0, id: 0, name: 0 }, '|Team': { __typename: 0, id: 0, size: 0 } } },
    };
    const relate: OperationArtifact = {
      ...mutation(
        'RelateMutation',
        'mutation RelateMutation($id: ID!, $to: ID) { relate(id: $id, to: $to) { __typename id related { __typename ... on User { id name } ... on Team { id size } } } }',
      ),
      optimistic: { keys: { Todo: ['id'] }, fields: { related: { keys: { User: ['id'] } } } },
    };
    function RelatedOne() {
      const related = (startQuery(relatedOne) as unknown as { todo: { related: Related } }).todo.related;
      return h('p', null, `one:${named(related)}`);
    }
    const links = [
      { name: 'over null, complete for its member', before: null, written: { __typename: 'User', id: 'u1', name: 'optimistic' }, during: 'one:optimistic' },
      { name: 'over null, without a field the query selects on its member', before: null, written: { __typename: 'User', id: 'u1' }, during: 'one:-' },
      { name: 'over an object of another member', before: { __typename: 'Team', id: 'g1', size: 4 }, written: { __typename: 'User', id: 'u1', name: 'optimistic' }, during: 'one:team of 4' },
    ];
    for (const { name, before, written, during } of links) {
      it(`shows an optimistic value's link of a union written ${name} as the query's shape for that member allows`, async () => {
        const server = createServer();
        server.todos[0]!.related = before;
        const answer = gate();
        server.hold = ({ operation }) => (operation === 'RelateMutation' ? answer.promise : undefined);
        start(server.client(), h(RelatedOne, { key: 'one' }), h(Mutator, { key: 'mutator' }));
        await until(() => expect(text()).toBe(`one:${named(before as Related)}`));
        const done = seen.mutate(relate, 'relate', { id: 't1', to: 'u1' }, { optimistic: { id: 't1', related: written } });
        try {
          await until(() => expect(text()).toBe(during));
          await sleep(30);
          expect(text()).toBe(during);
        } finally {
          answer.release();
          await done;
        }
        await until(() => expect(text()).toBe('one:confirmed'));
      });
    }

    it('leaves out of the list a row whose field holds query data without what the query selects on its member, without throwing', async () => {
      const server = createServer();
      server.todos = [
        { id: 't1', text: 'one', done: false, related: null },
        { id: 't2', text: 'two', done: false, related: { __typename: 'User', id: 'u9', name: 'Bob' } },
      ];
      const answer = gate();
      server.hold = ({ operation }) => (operation === 'AddRelatedMutation' ? answer.promise : undefined);
      // Another query's User, selected with its id only: the development guard throws on its name.
      const holderQuery = query('HolderQuery', 'query HolderQuery { todo(id: "t2") { __typename id related { __typename ... on User { id } ... on Team { id } } } }');
      let held: unknown;
      function Holder() {
        held = (startQuery(holderQuery) as unknown as { todo: { related: unknown } }).todo.related;
        return h('p', null, ' held');
      }
      const limit = 1;
      start(server.client(), h(Related, { key: 'related', limit }), h(Holder, { key: 'holder' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('list: t1:-[] held'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const done = seen.mutate(addTodo, 'addTodo', { text: 'new' }, {
        insert: { into, value: { __typename: 'Todo', id: temporaryId(), related: held, links: [] } },
        refetch: [],
      });
      try {
        await sleep(30);
        expect(text()).toBe('list: t1:-[] held');
      } finally {
        answer.release();
        await done;
        warn.mockRestore();
      }
      await until(() => expect(text()).toBe('list: t6:-[] held'));
    });

    it('leaves out of the list a row whose member lacks a field the query selects on it', async () => {
      const server = createServer();
      server.todos = [];
      const answer = gate();
      server.hold = ({ operation }) => (operation === 'AddRelatedMutation' ? answer.promise : undefined);
      const limit = run + 1;
      start(server.client(), h(Related, { key: 'related', limit }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('list:'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const done = seen.mutate(addTodo, 'addTodo', { text: 'new' }, {
        insert: { into, value: { __typename: 'Todo', id: temporaryId(), related: { __typename: 'User', id: 'u2' }, links: [] } },
        refetch: [],
      });
      try {
        await sleep(30);
        expect(text()).toBe('list:');
      } finally {
        answer.release();
        await done;
        warn.mockRestore();
      }
      await until(() => expect(text()).toBe('list: t6:-[]'));
    });
  });
}
