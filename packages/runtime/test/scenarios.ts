/**
 * Refetch and pagination, against a real GraphQL executor behind urql's document
 * cache. The same scenarios run in React and Preact (`react-pages.test.ts`,
 * `preact-pages.test.ts`); each provides a `View` that renders with its library.
 */
import { Client, cacheExchange, fetchExchange, mapExchange, type CombinedError, type Exchange } from '@urql/core';
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
import { buildSchema, execute, introspectionFromSchema, parse } from 'graphql';
import { afterEach, describe as vitestDescribe, expect, it as vitestIt } from 'vitest';
import { afterCacheExchange, type OperationArtifact, type Pages, type PreviousPages } from '../src/index.ts';
import { failureHoldsStarted, holdFailures } from '../src/bindings.ts';
import { lineOf, requestLog } from '../src/testing.ts';
import type { NextCallback, PageCallback, PageVariables } from '../src/pages.ts';
import { untilPasses, untilSteady } from '../../../vitest.shared.ts';
import { forwardView, mirrorWith, unmirrored } from './mirror.ts';

export interface Bindings {
  Provider: unknown;
  startQuery: unknown;
  startPages: unknown;
  startMutation: unknown;
  refetch: (target: unknown, options?: { requestPolicy?: 'network-only' | 'cache-and-network' }) => Promise<void>;
  errorsOf: unknown;
  isStale: unknown;
  isRefreshing: unknown;
}

/** What a test renders with: React or Preact. */
export interface View {
  h(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): unknown;
  Suspense: unknown;
  StrictMode?: unknown;
  /** React (where a test tells what differs). */
  react?: boolean;
  transition?(update: () => void): void;
  /** An error boundary that renders `error: <message>` in a button that resets it. */
  Boundary: unknown;
  /** Clicks the button of the error boundary that shows an error, as a user does. */
  reset(): void;
  /** Renders a tree into a fresh container, replacing what was rendered before. */
  render(tree: unknown): void;
  text(): string;
  unmount(): void;
  /**
   * Preact: holds passive effects, which wait for a frame, until `paint()` (what a slow
   * device does); `release()` paints and lets frames run as before.
   */
  frames?(): { paint(): void; release(): void };
  /** The framework's `useLayoutEffect` (runs as the render commits) and `useEffect` (after, where urql's hooks subscribe). */
  effects?: { useLayoutEffect(effect: () => void, deps: readonly unknown[]): void; useEffect(effect: () => void, deps: readonly unknown[]): void };
  /** `createContext`, `useContext` and `useState` of the framework. */
  hooks?: { createContext(value: unknown): unknown; useContext(context: unknown): unknown; useState<T>(value: T): [T, (value: T) => void] };
}

const schema = buildSchema(`
  type Query {
    todos(limit: Int): [Todo!]!
    todoPages(first: Int!, after: String, prefix: String): TodoConnection!
    todoList(offset: Int!, limit: Int!): [Todo!]!
    "The list read from its end (a chat): the last \`last\` before \`before\`, in list order. The list is the todos reversed (see \`mirror\`)."
    todoHistory(last: Int!, before: String, prefix: String): TodoConnection!
    "The list read from its end by offsets: \`limit\` items, \`skip\` from the end, in list order."
    todoTail(skip: Int!, limit: Int!): [Todo!]!
  }
  type Todo { id: ID! text: String price(currency: String): String }
  type TodoConnection { edges: [TodoEdge!]! pageInfo: PageInfo! }
  type TodoEdge { cursor: String! node: Todo! }
  type PageInfo { hasNextPage: Boolean! endCursor: String hasPreviousPage: Boolean! startCursor: String }
  type Mutation { removeTodo(id: ID!): Todo renameTodo(id: ID!, text: String!): Todo }
`);

/** An in-process server behind `fetch`, whose answers the test can slow down or fail. */
export function createServer(count = 7) {
  const server = {
    todos: Array.from({ length: count }, (_, index) => ({ id: `t${index + 1}`, text: `t${index + 1}` })),
    /** Every request, by operation name and variables. */
    requests: [] as { operation: string; variables: Record<string, unknown> }[],
    responses: 0,
    /** Responses that were failures without data. */
    failedResponses: 0,
    /** The next this many queries fail. */
    fail: 0,
    /** Queries with these variables fail. */
    failIf: (_variables: Record<string, unknown>) => false,
    /** Queries with these variables are answered `{ "data": null }`: neither data nor errors. */
    emptyIf: (_variables: Record<string, unknown>) => false,
    /** Failing queries fail with a network error, not a GraphQL error. */
    network: false,
    /** The resolver of `text` throws for the first and third todo: a result with data and errors. */
    partialFailure: false,
    /** The resolver of `text` throws in mutations: a mutation that rejects with partial data. */
    mutationTextFailure: false,
    /** Milliseconds each response takes, by request number. */
    delay: (_request: number, _variables: Record<string, unknown>) => 5,
    /**
     * A promise the response waits for after its delay, by request number: a test that is
     * about a request in flight releases it when it is ready, however busy the machine is.
     */
    hold: (_request: number, _variables: Record<string, unknown>): Promise<void> | undefined => undefined,
    /**
     * Queries answer the todos as they were when the request arrived, not when its answer
     * leaves: a slow answer read before a mutation ran shows the list from before it.
     */
    asArrived: false,
    /** Changes every todo's text: a refetch shows it. */
    revise(suffix: string) {
      for (const todo of server.todos) todo.text = `${todo.id}${suffix}`;
    },
    /**
     * A client behind urql's document cache, without a cache, or behind the cache exchange given
     * (Graphcache), with `afterCacheExchange()` right after it, as an app's own client takes it;
     * `before` sees every operation first.
     */
    client(cache: boolean | Exchange = true, before: Exchange[] = []): Client {
      const exchanges = [...before, ...(cache === false ? [] : [cache === true ? cacheExchange : cache, afterCacheExchange()]), fetchExchange];
      return new Client({ url: 'http://localhost/graphql', exchanges, fetch, preferGetMethod: false });
    },
    /** The server behind `fetch`, for a client with exchanges of its own. */
    fetch: (...args: Parameters<typeof fetch>) => fetch(...args),
  };
  const rootValue = {
    todos: ({ limit }: { limit?: number | null }) => server.todos.slice(0, limit ?? undefined),
    todoPages: ({ first, after, prefix }: { first: number; after?: string | null; prefix?: string | null }) => {
      const list = server.todos.filter((todo) => !prefix || todo.text.startsWith(prefix));
      const start = after ? list.findIndex((todo) => todo.id === after) + 1 : 0;
      const slice = list.slice(start, start + first);
      return {
        edges: slice.map((node) => ({ cursor: node.id, node })),
        pageInfo: { hasNextPage: start + first < list.length, endCursor: slice.at(-1)?.id ?? null, hasPreviousPage: start > 0, startCursor: slice[0]?.id ?? null },
      };
    },
    todoList: ({ offset, limit }: { offset: number; limit: number }) => server.todos.slice(offset, offset + limit),
    // The mirrored list (see `mirror`): the todos reversed, read from its end. Its last page is
    // the todos' first, in the opposite order: a `{ previous }` feed shows, in list order, what
    // a forward feed of the todos shows reversed.
    todoHistory: ({ last, before, prefix }: { last: number; before?: string | null; prefix?: string | null }) => {
      const list = server.todos.filter((todo) => !prefix || todo.text.startsWith(prefix)).reverse();
      const end = before ? list.findIndex((todo) => todo.id === before) : list.length;
      const start = Math.max(0, (end < 0 ? list.length : end) - last);
      const slice = list.slice(start, end < 0 ? list.length : end);
      return {
        edges: slice.map((node) => ({ cursor: node.id, node })),
        pageInfo: { hasNextPage: false, endCursor: slice.at(-1)?.id ?? null, hasPreviousPage: start > 0, startCursor: slice[0]?.id ?? null },
      };
    },
    todoTail: ({ skip, limit }: { skip: number; limit: number }) => {
      const list = [...server.todos].reverse();
      return list.slice(Math.max(0, list.length - skip - limit), Math.max(0, list.length - skip));
    },
    renameTodo: ({ id, text }: { id: string; text: string }) => {
      const todo = server.todos.find((candidate) => candidate.id === id);
      if (todo) todo.text = text;
      return todo;
    },
    removeTodo: ({ id }: { id: string }) => {
      const removed = server.todos.find((todo) => todo.id === id);
      server.todos = server.todos.filter((todo) => todo !== removed);
      return removed;
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { query: string; operationName: string; variables?: Record<string, unknown> };
    const variables = body.variables ?? {};
    const number = server.requests.push({ operation: body.operationName, variables });
    const mutation = body.query.trimStart().startsWith('mutation');
    const arrived = server.asArrived && !mutation ? server.todos.map((todo) => ({ ...todo })) : undefined;
    await new Promise((resolve) => setTimeout(resolve, server.delay(number, variables)));
    await server.hold(number, variables);
    if (!mutation && (server.fail > 0 || server.failIf(variables))) {
      if (server.fail > 0) server.fail--;
      server.failedResponses++;
      if (server.network) throw new TypeError('The server is down');
      return Response.json({ errors: [{ message: 'The server is down' }] });
    }
    if (!mutation && server.emptyIf(variables)) {
      server.failedResponses++;
      return Response.json({ data: null });
    }
    const live = server.todos;
    if (arrived) server.todos = arrived;
    // The resolvers read the todos as the call runs: what the request found, then the list again.
    const executed = execute({
      schema,
      document: parse(body.query),
      rootValue,
      variableValues: variables,
      fieldResolver(source, args, context, info) {
        if (mutation && server.mutationTextFailure && info.parentType.name === 'Todo' && info.fieldName === 'text') {
          throw new Error('Mutation text failed');
        }
        if (server.partialFailure && info.parentType.name === 'Todo' && info.fieldName === 'text' && source === server.todos[0]) {
          throw new Error('Text resolver failed');
        }
        if (server.partialFailure && info.parentType.name === 'Todo' && info.fieldName === 'text' && source === server.todos[2]) {
          throw new Error('Text resolver failed');
        }
        // Every todo costs its number, in the currency asked for.
        if (info.parentType.name === 'Todo' && info.fieldName === 'price') return `${String(source.id).slice(1)} ${String(args.currency)}`;
        const value = source[info.fieldName];
        return typeof value === 'function' ? value.call(source, args, context, info) : value;
      },
    });
    if (arrived) server.todos = live;
    const result = await executed;
    server.responses++;
    return Response.json(result);
  };
  return server;
}

/** A query as the compiler writes it: a pages operation lists the key fields of what its pages contain. */
const artifact = (name: string, document: string): OperationArtifact =>
  ({ kind: 'query', name, id: name, document, typenames: ['Todo'], ...(name.endsWith('PagesQuery') ? { keys: { Todo: ['id'] } } : {}) });

/** A Graphcache that knows the schema: it hands out what it has of a query, marked `partial`, where the missing fields may be null. */
export const schemaGraphcache = () => graphcache({ schema: introspectionFromSchema(schema) });

/** `startQuery().todos({ limit })` reading `text` and `price({ currency: 'EUR' })`: a query a warm cache has only in part. */
const pricesQuery = artifact('PricesQuery', 'query PricesQuery($limit: Int) { todos(limit: $limit) { __typename id text price(currency: "EUR") } }');

/** What the compiler makes of `startQuery().todos({ limit })`, reading `text`. */
const todosQuery = artifact('TodosQuery', 'query TodosQuery($limit: Int) { todos(limit: $limit) { __typename id text } }');

/** `startPages((query, after: string | null = null) => query.todoPages({ first: 2, after, prefix }), ...)`. */
const feedQuery = artifact(
  'Feed_feedPagesQuery',
  'query Feed_feedPagesQuery($first: Int!, $after: String, $prefix: String) { todoPages(first: $first, after: $after, prefix: $prefix) { __typename ' +
    'edges { __typename cursor node { __typename id text } } pageInfo { __typename hasNextPage endCursor } } }',
);

/** `startPages((query, offset = 0) => query.todoList({ offset, limit: 2 }), ...)`. */
const listQuery = artifact(
  'List_listPagesQuery',
  'query List_listPagesQuery($offset: Int!, $limit: Int!) { todoList(offset: $offset, limit: $limit) { __typename id text } }',
);

const removeMutation: OperationArtifact = {
  kind: 'mutation',
  name: 'RemoveMutation',
  id: 'remove',
  document: 'mutation RemoveMutation($id: ID!) { removeTodo(id: $id) { __typename id } }',
};

const renameMutation: OperationArtifact = {
  kind: 'mutation',
  name: 'RenameMutation',
  id: 'rename',
  document: 'mutation RenameMutation($id: ID!, $text: String!) { renameTodo(id: $id, text: $text) { __typename id text } }',
};

interface Todo {
  id: string;
  text: string;
}
interface Connection {
  edges: { cursor: string; node: Todo }[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

/**
 * Waits until `check` passes, or fails with its last error: a look every 2 ms, given up only once
 * `timeout` ms have passed and it has looked `timeout / 2` times (`lookUntil`), so a stall of the
 * whole process under load does not use up the wait. A hang still fails, after at least `timeout` ms.
 */
export async function until(check: () => void, timeout = 2000): Promise<void> {
  await untilPasses(check, { timeout, every: 2 });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * For "nothing more happens": where the runtime gives no point after which nothing more can
 * be sent or shown, a test waits this long and then looks. Not for waiting until something
 * happens (that is `until`, or a `gate` on the server's answer).
 */
export const quiet = (ms = 50) => sleep(ms);

/**
 * For a check that must come true and stay true: looks until it passes (`until`), then checks it again after a quiet
 * `ms`, the time something that must not come had before. A busy machine makes the first part longer, never the check
 * fail.
 */
export const steady = (check: () => void, ms = 30, timeout = 2000) => untilSteady(check, { timeout, every: 2, quiet: () => sleep(ms) });

/**
 * A promise the test releases: the server holds an answer on it (`server.hold`) until the
 * test has looked at what shows while it is on its way, however busy the machine is.
 */
export function gate(): { promise: Promise<void>; release(): void } {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

/**
 * A poll's ticks, held for the test to fire: every timer set for `at least` milliseconds or
 * more waits in a list instead of running (the runtime's own timers and the test's waits are
 * shorter, and run as usual). A test counts the requests each tick causes, and the timers that
 * wait, however busy the machine is.
 */
export function heldTimers(atLeast: number): { pending(): number; fire(): void; advance(ms: number): void; until(check: () => void): Promise<void>; restore(): void } {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const realNow = Date.now;
  let skew = 0;
  const held = new Map<object, () => void>();
  globalThis.setTimeout = ((run: () => void, delay?: number, ...args: unknown[]) => {
    if ((delay ?? 0) < atLeast) return realSet(run, delay, ...args);
    const id = {};
    held.set(id, () => run(...(args as [])));
    return id;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: unknown) => {
    if (id && typeof id === 'object' && held.delete(id)) return;
    realClear(id as Parameters<typeof clearTimeout>[0]);
  }) as typeof clearTimeout;
  return {
    pending: () => held.size,
    fire() {
      const [id, run] = [...held][0] ?? [];
      if (!id) throw new Error('no timer is held');
      held.delete(id);
      run!();
    },
    /** Moves `Date.now()` on by `ms`, as time passing while no tick is fired. Not inside an `until`. */
    advance(ms: number) {
      skew += ms;
      Date.now = () => realNow() + skew;
    },
    /** `until`, firing the held tick whenever one waits (a tick each time the poll is idle and set). */
    until(check: () => void) {
      return until(() => {
        if (held.size) this.fire();
        check();
      });
    },
    restore() {
      globalThis.setTimeout = realSet;
      globalThis.clearTimeout = realClear;
      Date.now = realNow;
    },
  };
}

/**
 * A feed's operation for the mirrored list (`todoHistory`, `todoTail`), keeping the response
 * keys and variable names of the forward one (see mirror.ts).
 */
export const mirror = mirrorWith([
  [/(\b\w+: )?todoPages\(first: \$first, after: \$after/g, (alias) => `${alias ?? 'todoPages: '}todoHistory(last: $first, before: $after`],
  [/(\b\w+: )?todoList\(offset: \$offset, limit: \$limit\)/g, (alias) => `${alias ?? 'todoList: '}todoTail(skip: $offset, limit: $limit)`],
]);

/** What a feed test's body names: a feed component of the scenarios, or `startPages` itself. */
const FEED_TEST = /\b(?:Feed|PolicyFeed|List|PricedList|startPages)\b/;

/**
 * The scenarios, with the feeds started as compiled code starts them: `calls` passes the
 * operation and the two functions to `startPages()`; `previous` runs only the tests of feeds,
 * as `{ previous }` feeds over the mirrored list (see `mirror`), case for case: what each
 * shows, read through `forwardView`, is what the forward feed shows. A feed definition
 * (`startPages(definition, arg)`) hands the same functions on to the same feed: the
 * compiled definitions of feed-definitions.test.ts and later-mount.ts run that way.
 */
export function scenarios(view: View, bindings: Bindings, through: 'calls' | 'previous' = 'calls'): void {
  const { h, Suspense, Boundary } = view;
  const it = (through === 'calls'
    ? vitestIt
    : (name: string, fn: () => unknown, timeout?: number) => {
        if (FEED_TEST.test(String(fn))) vitestIt(`${name} (a { previous } feed)`, fn as () => Promise<void>, timeout);
      }) as typeof vitestIt;
  const describe = (through === 'calls'
    ? vitestDescribe
    : (name: string, fn: () => void) => {
        if (FEED_TEST.test(String(fn))) vitestDescribe(name, fn);
      }) as typeof vitestDescribe;
  const startQuery = bindings.startQuery as (artifact: OperationArtifact, variables?: object, options?: object) => { todos: Todo[] };
  const call = bindings.startPages as <T>(...args: unknown[]) => Pages<T>;
  /** `startPages(artifact, variables, page, next, options)`, or the same feed as a `{ previous }` one over the mirrored list. */
  const startPages = <T>(artifact: OperationArtifact, variables: PageVariables, page: PageCallback, next: NextCallback, options?: object): Pages<T> => {
    if (through === 'calls') return call<T>(artifact, variables, page, next, options);
    return forwardView(call(mirror(artifact), variables, page, { previous: next }, options) as unknown as PreviousPages<T>);
  };
  const errorsOf = (target: unknown) => (bindings.errorsOf as (target: unknown) => readonly { message: string; path?: readonly (string | number)[] }[])(unmirrored(target));
  const isStale = (target: unknown) => (bindings.isStale as (target: unknown) => boolean)(unmirrored(target));
  const startMutation = bindings.startMutation as () => (artifact: OperationArtifact, field: string, variables: object) => Promise<unknown>;
  const refetch: Bindings['refetch'] = (target, options) => bindings.refetch(unmirrored(target), options);
  /** The schema field the connection feed reads: the mirrored list's for a `{ previous }` feed (an app's Graphcache updater names it). */
  const pagesField = through === 'previous' ? 'todoHistory' : 'todoPages';
  /**
   * Where the first todo's text is in a connection page's data, as an error names it: a
   * `{ previous }` feed's page is in list order, the mirrored list's, so it is the page's last edge.
   */
  const firstText = through === 'previous' ? 'todoHistory.edges.1.node.text' : 'todoPages.edges.0.node.text';

  /** Counts fallbacks shown: a refetch or a later page must not show one. */
  let fallbacks = 0;
  const Fallback = () => {
    fallbacks++;
    return h('p', null, 'Loading');
  };
  const app = (client: Client, child: unknown) =>
    h(bindings.Provider, { value: client }, h(Boundary, null, h(Suspense, { fallback: h(Fallback, null) }, child)));

  /** What the latest render of a component handed out, for the test to act on as an event handler would. */
  const seen: { query?: unknown; feed?: Pages<unknown>; renders: string[][] } = { renders: [] };

  function Todos(props: { limit: number; policy?: string; partial?: boolean }) {
    const query = startQuery(todosQuery, { limit: props.limit }, props.policy || props.partial ? { requestPolicy: props.policy, partial: props.partial } : undefined);
    seen.query = query;
    return h('p', null, query.todos.map((todo) => todo.text).join(','));
  }

  function Feed(props: { prefix?: string; partial?: boolean }) {
    const feed = startPages<Connection>(
      feedQuery,
      (after = null) => [{ first: 2, after, prefix: props.prefix }, after],
      (query, after) => (query as { todoPages: Connection }).todoPages,
      (page) => (page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : undefined,
      props.partial ? { partial: true } : undefined,
    );
    seen.feed = feed as Pages<unknown>;
    const ids = feed.pages.flatMap((page) => page.edges).map((edge) => edge.node.text);
    seen.renders.push(ids);
    return h('p', null, `${ids.join(',')}${feed.hasMore ? ' +' : ''}${feed.loading ? ' …' : ''}${feed.error ? ' !' : ''}`);
  }

  function PolicyFeed(props: { policy: string }) {
    const feed = startPages<Connection>(
      feedQuery,
      (after = null) => [{ first: 2, after }, after],
      (query) => (query as { todoPages: Connection }).todoPages,
      (page) => (page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : undefined,
      { requestPolicy: props.policy },
    );
    const ids = feed.pages.flatMap((page) => page.edges).map((edge) => edge.node.text);
    return h('p', null, `${ids.join(',')}${feed.hasMore ? ' +' : ''}`);
  }

  function List() {
    const feed = startPages<Todo[]>(
      listQuery,
      (offset = 0) => [{ offset, limit: 2 }, offset],
      (query, offset) => (query as { todoList: Todo[] }).todoList,
      (page, offset) => ((page as Todo[]).length === 2 ? (offset as number) + 2 : undefined),
    );
    seen.feed = feed as Pages<unknown>;
    const ids = feed.pages.flat().map((todo) => todo.text);
    seen.renders.push(ids);
    return h('p', null, `${ids.join(',')}${feed.hasMore ? ' +' : ''}`);
  }

  afterEach(() => {
    view.unmount();
    holdFailures(1000);
  });

  const start = (server: ReturnType<typeof createServer>, child: unknown) => {
    const client = server.client();
    seen.renders = [];
    view.render(app(client, child));
    return client;
  };

  function Prices(props: { limit: number; partial?: boolean; policy?: string }) {
    const query = startQuery(pricesQuery, { limit: props.limit }, props.partial || props.policy ? { partial: props.partial, requestPolicy: props.policy } : undefined) as unknown as { todos: (Todo & { price: string | null })[] };
    seen.query = query;
    const text = query.todos.map((todo) => `${todo.text}=${todo.price ?? '-'}`).join(',');
    seen.renders.push([text]);
    return h('p', null, text);
  }

  for (const policy of [undefined, 'cache-first', 'cache-and-network', 'network-only'] as const) {
    describe(`a query a schema-aware Graphcache has only in part (${policy ?? 'default policy'})`, () => {
      const warm = async (server: ReturnType<typeof createServer>) => {
        const client = server.client(schemaGraphcache());
        view.render(app(client, h(Todos, { limit: 2 })));
        await until(() => expect(view.text()).toBe('t1,t2'));
        seen.renders = [];
        return client;
      };

      it('goes to the error boundary when its request fails, showing nothing of the cache', async () => {
        const server = createServer();
        const client = await warm(server);
        server.fail = 1;
        view.render(app(client, h(Prices, { limit: 2, policy })));
        await until(() => expect(view.text()).toBe('error: PricesQuery failed: The server is down'));
        expect(seen.renders).toEqual([]);
      });

      it('stays pending until the whole result is in', async () => {
        const server = createServer();
        const client = await warm(server);
        server.delay = () => 60;
        const before = fallbacks;
        view.render(app(client, h(Prices, { limit: 2, policy })));
        await until(() => expect(view.text()).toBe('t1=1 EUR,t2=2 EUR'));
        expect(fallbacks).toBeGreaterThan(before);
        expect(seen.renders.flat()).toEqual(seen.renders.flat().map(() => 't1=1 EUR,t2=2 EUR'));
      });
    });
  }

  /** `List` reading `price({ currency: 'EUR' })` too: pages a warm cache has only in part. */
  const pricedList = artifact(
    'PricedList_listPagesQuery',
    'query PricedList_listPagesQuery($offset: Int!, $limit: Int!) { todoList(offset: $offset, limit: $limit) { __typename id text price(currency: "EUR") } }',
  );
  function PricedList() {
    const feed = startPages<(Todo & { price: string | null })[]>(
      pricedList,
      (offset = 0) => [{ offset, limit: 2 }, offset],
      (query) => (query as { todoList: (Todo & { price: string | null })[] }).todoList,
      (page, offset) => ((page as Todo[]).length === 2 ? (offset as number) + 2 : undefined),
    );
    seen.feed = feed as Pages<unknown>;
    const ids = feed.pages.flat().map((todo) => `${todo.text}=${todo.price ?? '-'}`);
    seen.renders.push(ids);
    return h('p', null, `${ids.join(',')}${feed.hasMore ? ' +' : ''}${feed.loading ? ' …' : ''}${feed.error ? ' !' : ''}`);
  }
  const warmList = async (server: ReturnType<typeof createServer>) => {
    const client = server.client(schemaGraphcache());
    view.render(app(client, h(List, null)));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    view.render(app(client, h('p', null, 'away')));
    seen.renders = [];
    return client;
  };

  it("a feed's first page a schema-aware Graphcache has only in part goes to the error boundary when its request fails", async () => {
    const server = createServer();
    const client = await warmList(server);
    server.fail = 1;
    view.render(app(client, h(PricedList, null)));
    await until(() => expect(view.text()).toBe('error: PricedList_listPagesQuery failed: The server is down'));
    expect(seen.renders).toEqual([]);
  });

  it("a feed's pages a schema-aware Graphcache has only in part show once the whole page is in, and a failed one is a failed page", async () => {
    const server = createServer();
    const client = await warmList(server);
    server.delay = () => 40;
    view.render(app(client, h(PricedList, null)));
    await until(() => expect(view.text()).toBe('t1=1 EUR,t2=2 EUR +'));
    server.fail = 1;
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1=1 EUR,t2=2 EUR + !'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1=1 EUR,t2=2 EUR,t3=3 EUR,t4=4 EUR +'));
    expect(seen.renders.flat().some((text) => text.endsWith('=-'))).toBe(false);
  });

  it('a query a schema-aware Graphcache has only in part shows that part first with partial: true', async () => {
    const server = createServer();
    const client = server.client(schemaGraphcache());
    view.render(app(client, h(Todos, { limit: 2 })));
    await until(() => expect(view.text()).toBe('t1,t2'));
    seen.renders = [];
    server.delay = () => 60;
    view.render(app(client, h(Prices, { limit: 2, partial: true })));
    await until(() => expect(view.text()).toBe('t1=1 EUR,t2=2 EUR'));
    expect(seen.renders.flat()[0]).toBe('t1=-,t2=-');
  });

  it('under cache-only, a query a schema-aware Graphcache has only in part is not in the cache, like one it lacks', async () => {
    const server = createServer();
    const client = server.client(schemaGraphcache());
    view.render(app(client, h(Todos, { limit: 2 })));
    await until(() => expect(view.text()).toBe('t1,t2'));
    seen.renders = [];
    const requests = server.requests.length;
    view.render(app(client, h(Prices, { limit: 2, policy: 'cache-only' })));
    await sleep(50);
    const partly = view.text();
    view.render(app(client, h(Prices, { limit: 3, policy: 'cache-only' })));
    await sleep(50);
    expect(partly).toBe(view.text());
    expect(seen.renders).toEqual([]);
    expect(server.requests.length).toBe(requests);
  });

  it('refetch keeps the data on screen, shows the fresh data, and resolves once it is in', async () => {
    const server = createServer();
    start(server, h(Todos, { limit: 2 }));
    await until(() => expect(view.text()).toBe('t1,t2'));
    const before = fallbacks;
    server.revise('!');
    const held = gate();
    server.hold = () => held.promise;
    const asked = server.requests.length;
    const done = refetch(seen.query);
    // The answer is held until the test has looked: the request is out, the data stays.
    await until(() => expect(server.requests.length).toBe(asked + 1));
    await sleep(10);
    expect(view.text()).toBe('t1,t2');
    held.release();
    await done;
    await until(() => expect(view.text()).toBe('t1!,t2!'));
    expect(fallbacks).toBe(before);
    view.unmount();
  });

  it('a failed refetch rejects with a QueryError (a CombinedError) and keeps the UI mounted', async () => {
    const server = createServer();
    start(server, h(Todos, { limit: 2 }));
    await until(() => expect(view.text()).toBe('t1,t2'));
    server.fail = 1;
    const error = await refetch(seen.query).then(() => undefined, (reason: CombinedError) => reason);
    expect(error?.name).toBe('QueryError');
    expect(error?.message).toContain('The server is down');
    await sleep(20);
    expect(view.text()).toBe('t1,t2');
    // And it recovers on the next refetch.
    server.revise('?');
    await refetch(seen.query);
    await until(() => expect(view.text()).toBe('t1?,t2?'));
    view.unmount();
  });

  it('refetch from an earlier render refreshes the request on screen now', async () => {
    const server = createServer();
    const client = start(server, h(Todos, { limit: 1 }));
    await until(() => expect(view.text()).toBe('t1'));
    const earlier = seen.query;
    view.render(app(client, h(Todos, { limit: 3 })));
    await until(() => expect(view.text()).toBe('t1,t2,t3'));
    server.requests.length = 0;
    server.revise('*');
    await refetch(earlier);
    expect(server.requests.map((request) => request.variables)).toEqual([{ limit: 3 }]);
    await until(() => expect(view.text()).toBe('t1*,t2*,t3*'));
    view.unmount();
  });

  it('two refetches of a request in flight share it', async () => {
    const server = createServer();
    start(server, h(Todos, { limit: 2 }));
    await until(() => expect(view.text()).toBe('t1,t2'));
    server.requests.length = 0;
    server.delay = () => 20;
    await Promise.all([refetch(seen.query), refetch(seen.query)]);
    expect(server.requests).toHaveLength(1);
    view.unmount();
  });

  // Two components reading the same query: a custom hook such as `useViewer()` called in
  // both, or two instances of one component. They share one request and both render.
  const boundary = (key: string, child: unknown) => h(Suspense, { key, fallback: h(Fallback, null) }, child);

  it('mounts two readers of one query under one Suspense boundary', async () => {
    const server = createServer();
    start(server, [h(Todos, { key: 'a', limit: 2 }), h(Todos, { key: 'b', limit: 2 })]);
    await until(() => expect(view.text()).toBe('t1,t2t1,t2'));
    expect(server.responses).toBe(1);
  });

  it('mounts two readers of one query under separate Suspense boundaries', async () => {
    const server = createServer();
    start(server, [boundary('a', h(Todos, { limit: 2 })), boundary('b', h(Todos, { limit: 2 }))]);
    await until(() => expect(view.text()).toBe('t1,t2t1,t2'));
    expect(server.responses).toBe(1);
  });

  it('mounts three readers of one query', async () => {
    const server = createServer();
    start(server, [h(Todos, { key: 'a', limit: 2 }), boundary('b', h(Todos, { limit: 2 })), h(Todos, { key: 'c', limit: 2 })]);
    await until(() => expect(view.text()).toBe('t1,t2t1,t2t1,t2'));
    expect(server.responses).toBe(1);
  });

  it('mounts readers of one query with different variables side by side', async () => {
    const server = createServer();
    start(server, [h(Todos, { key: 'a', limit: 2 }), h(Todos, { key: 'b', limit: 3 }), h(Todos, { key: 'c', limit: 2 })]);
    await until(() => expect(view.text()).toBe('t1,t2t1,t2,t3t1,t2'));
    expect(server.responses).toBe(2);
  });

  it('mounts a reader of a query inside a component that reads it too', async () => {
    const server = createServer();
    function Outer() {
      const query = startQuery(todosQuery, { limit: 2 });
      return h('div', null, h('p', null, query.todos.length), h(Todos, { limit: 2 }));
    }
    start(server, h(Outer, null));
    await until(() => expect(view.text()).toBe('2t1,t2'));
    expect(server.responses).toBe(1);
  });

  it('mounts two readers of one query with a client without a cache', async () => {
    const server = createServer();
    view.render(app(server.client(false), [h(Todos, { key: 'a', limit: 2 }), h(Todos, { key: 'b', limit: 2 })]));
    await until(() => expect(view.text()).toBe('t1,t2t1,t2'));
    await sleep(50);
    expect(view.text()).toBe('t1,t2t1,t2');
  });

  it('mounts three readers of one query with a client without a cache under separate boundaries', async () => {
    const server = createServer();
    const readers = ['a', 'b', 'c'].map((key) => boundary(key, h(Todos, { limit: 2 })));
    view.render(app(server.client(false), readers));
    await until(() => expect(view.text()).toBe('t1,t2t1,t2t1,t2'));
    await sleep(50);
    const mounted = server.requests.length;
    await until(() => expect(view.text()).toBe('t1,t2t1,t2t1,t2'));
    await quiet();
    expect(view.text()).toBe('t1,t2t1,t2t1,t2');
    expect(server.requests).toHaveLength(mounted);
    // Without a cache each hook that subscribes sends the request once more; none repeats.
    expect(mounted).toBeLessThanOrEqual(readers.length + 1);
  });

  it('refetches two mounted readers of one query with one request', async () => {
    const server = createServer();
    start(server, [h(Todos, { key: 'a', limit: 2 }), h(Todos, { key: 'b', limit: 2 })]);
    await until(() => expect(view.text()).toBe('t1,t2t1,t2'));
    server.revise('!');
    server.requests.length = 0;
    await refetch(seen.query);
    await until(() => expect(view.text()).toBe('t1!,t2!t1!,t2!'));
    expect(server.requests).toHaveLength(1);
  });

  it('refreshes two readers of one query mounted in sequence from a shared request', async () => {
    const server = createServer();
    const client = start(server, h(Todos, { key: 'a', limit: 2 }));
    await until(() => expect(view.text()).toBe('t1,t2'));
    const target = seen.query;
    view.render(app(client, [h(Todos, { key: 'a', limit: 2 }), h(Todos, { key: 'b', limit: 2 })]));
    await until(() => expect(view.text()).toBe('t1,t2t1,t2'));
    await quiet();
    expect(server.responses).toBe(1);
    server.revise('!');
    server.requests.length = 0;
    await refetch(target);
    await until(() => expect(view.text()).toBe('t1!,t2!t1!,t2!'));
    expect(server.requests).toHaveLength(1);
  });

  it('a reader that unmounts while loading leaves nothing behind for a reader under another client', async () => {
    const before = createServer();
    before.delay = () => 30;
    start(before, h(Todos, { limit: 2 }));
    await until(() => expect(before.requests).toHaveLength(1));
    view.unmount();
    const after = createServer();
    after.revise('!');
    start(after, h(Todos, { limit: 2 }));
    await until(() => expect(view.text()).toBe('t1!,t2!'));
    await sleep(50);
    expect(view.text()).toBe('t1!,t2!');
    after.revise('?');
    await refetch(seen.query);
    await until(() => expect(view.text()).toBe('t1?,t2?'));
  });

  it('keeps one urql context per request policy, and passes the policy on', async () => {
    const server = createServer();
    const client = start(server, h(Todos, { limit: 2, policy: 'network-only' }));
    await until(() => expect(view.text()).toBe('t1,t2'));
    // A mount sends the request once, network-only too: the component mounts with the result
    // its render waited for (the guide, Request policies).
    await quiet();
    expect(server.requests).toHaveLength(1);
    const requests = server.requests.length;
    // Rendering again with the same policy does not start the query over.
    view.render(app(client, h(Todos, { limit: 2, policy: 'network-only' })));
    await quiet();
    expect(server.requests.length).toBe(requests);
    view.unmount();
  });

  it('refetch explains what it takes, and that it must not run while rendering', async () => {
    const server = createServer();
    start(server, h(Todos, { limit: 1 }));
    await until(() => expect(view.text()).toBe('t1'));
    const query = seen.query as { todos: Todo[] };
    expect(() => refetch({ ...query })).toThrow(/takes what startQuery\(\) or startPages\(\) returned[\s\S]*onRefresh prop/);
    expect(() => refetch(query.todos)).toThrow(/takes what startQuery\(\)/);
    view.unmount();

    function Rendering() {
      const data = startQuery(todosQuery, { limit: 1 });
      void refetch(data);
      return null;
    }
    start(server, h(Rendering, null));
    await until(() => expect(view.text()).toMatch(/^error: .*while rendering/));
    view.unmount();
  });

  it('the first page suspends; loadMore appends without a fallback and dedupes', async () => {
    const server = createServer();
    server.delay = () => 20;
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('Loading'));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    const before = fallbacks;
    server.requests.length = 0;
    server.delay = () => 20;
    const feed = seen.feed!;
    const first = feed.loadMore();
    const second = feed.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 + …'));
    await Promise.all([first, second]);
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    expect(server.requests.map((request) => request.variables)).toEqual([{ first: 2, after: 't2' }]);
    expect(fallbacks).toBe(before);
    view.unmount();
  });

  it('a failed page sets error, keeps the pages, and loadMore retries', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.fail = 1;
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 + !'));
    expect(seen.feed!.error?.message).toContain('The server is down');
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    expect(seen.feed!.error).toBeUndefined();
    view.unmount();
  });

  it('hasMore turns false on the last page, and loadMore then does nothing', async () => {
    const server = createServer(5);
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4,t5'));
    expect(seen.feed!.hasMore).toBe(false);
    const requests = server.requests.length;
    await seen.feed!.loadMore();
    expect(server.requests.length).toBe(requests);
    view.unmount();
  });

  it('starts over from the first page when another variable changes, ignoring late results', async () => {
    const server = createServer();
    const client = start(server, h(Feed, { prefix: 't' }));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.delay = (_number, variables) => (variables.after ? 60 : 5);
    const late = seen.feed!.loadMore();
    await sleep(5);
    view.render(app(client, h(Feed, { prefix: 't1' })));
    await until(() => expect(view.text()).toBe('t1'));
    await late;
    await sleep(80);
    expect(view.text()).toBe('t1');
    view.unmount();
  });

  it('keeps pages consistent when a mutation removes an item from the first of three pages', async () => {
    const server = createServer();
    let remove!: (id: string) => Promise<unknown>;
    function Remover() {
      const mutation = startMutation();
      remove = (id) => mutation(removeMutation, 'removeTodo', { id });
      return null;
    }
    start(server, [h(Feed, { key: 'feed' }), h(Remover, { key: 'remover' })]);
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4,t5,t6 +'));
    // Pages answer in a different order than they were asked.
    server.delay = (number) => [30, 5, 15][number % 3]!;
    seen.renders = [];
    await remove('t1');
    await until(() => expect(view.text()).toBe('t2,t3,t4,t5,t6,t7'));
    for (const ids of seen.renders) expect(new Set(ids).size).toBe(ids.length);
    view.unmount();
  });

  // A root feed whose page one changes under a cache update (Graphcache): the later pages
  // are asked for again when its members changed, not when only a field of an item did.
  for (const change of ['a renamed item', 'an item removed by the cache'] as const) {
    it(`a root feed whose page one Graphcache updates with ${change} ${change === 'a renamed item' ? 'asks for no page' : 'asks for the later pages again'}`, async () => {
      const server = createServer();
      const client = server.client(graphcache({
        keys: { TodoConnection: () => null, TodoEdge: () => null, PageInfo: () => null },
        updates: {
          Mutation: {
            // The app's own update: the removed todo leaves every loaded page.
            removeTodo(_result, args, cache) {
              for (const field of cache.inspectFields('Query').filter((candidate) => candidate.fieldName === pagesField)) {
                const connection = cache.resolve('Query', field.fieldKey) as string;
                const edges = (cache.resolve(connection, 'edges') as string[]).filter((edge) => cache.resolve(cache.resolve(edge, 'node') as string, 'id') !== args.id);
                cache.link(connection, 'edges', edges);
              }
            },
          },
        },
      }));
      let mutate!: () => Promise<unknown>;
      function Mutator() {
        const mutation = startMutation();
        mutate = () => (change === 'a renamed item' ? mutation(renameMutation, 'renameTodo', { id: 't1', text: 'renamed' }) : mutation(removeMutation, 'removeTodo', { id: 't1' }));
        return null;
      }
      view.render(app(client, [h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' })]));
      await until(() => expect(view.text()).toBe('t1,t2 +'));
      await seen.feed!.loadMore();
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('t1,t2,t3,t4,t5,t6 +'));
      const requests = server.requests.length;
      await mutate();
      const expected = change === 'a renamed item' ? 'renamed,t2,t3,t4,t5,t6 +' : 't2,t3,t4,t5,t6 +';
      await until(() => expect(view.text()).toBe(expected));
      await sleep(40);
      expect(view.text()).toBe(expected);
      const sent = server.requests.slice(requests).map(({ operation, variables }) => `${operation}${variables.after ? `(${variables.after as string})` : ''}`);
      if (change === 'a renamed item') expect(sent).toEqual(['RenameMutation']);
      else expect(sent).toEqual(['RemoveMutation', 'Feed_feedPagesQuery(t2)', 'Feed_feedPagesQuery(t4)']);
    });
  }

  // Only page one's new members make the pages after it older (see `moved` in pages.ts):
  // a later page whose members a cache update changed, with the same next parameter, leads
  // to the same pages, and nothing is asked for again.
  it('a root feed whose page two Graphcache updates with an item removed by the cache asks for no page', async () => {
    const server = createServer();
    const client = server.client(graphcache({
      keys: { TodoConnection: () => null, TodoEdge: () => null, PageInfo: () => null },
      updates: {
        Mutation: {
          // The app's own update: the removed todo leaves every loaded page (its pageInfo stays).
          removeTodo(_result, args, cache) {
            for (const field of cache.inspectFields('Query').filter((candidate) => candidate.fieldName === pagesField)) {
              const connection = cache.resolve('Query', field.fieldKey) as string;
              const edges = (cache.resolve(connection, 'edges') as string[]).filter((edge) => cache.resolve(cache.resolve(edge, 'node') as string, 'id') !== args.id);
              cache.link(connection, 'edges', edges);
            }
          },
        },
      },
    }));
    let mutate!: () => Promise<unknown>;
    function Mutator() {
      const mutation = startMutation();
      mutate = () => mutation(removeMutation, 'removeTodo', { id: 't3' });
      return null;
    }
    view.render(app(client, [h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' })]));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4,t5,t6 +'));
    const requests = server.requests.length;
    await mutate();
    await until(() => expect(view.text()).toBe('t1,t2,t4,t5,t6 +'));
    await sleep(40);
    expect(view.text()).toBe('t1,t2,t4,t5,t6 +');
    expect(server.requests.slice(requests).map(({ operation }) => operation)).toEqual(['RemoveMutation']);
  });

  it('keeps offset pages consistent through a removal', async () => {
    const server = createServer();
    let remove!: (id: string) => Promise<unknown>;
    function Remover() {
      const mutation = startMutation();
      remove = (id) => mutation(removeMutation, 'removeTodo', { id });
      return null;
    }
    start(server, [h(List, { key: 'list' }), h(Remover, { key: 'remover' })]);
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.delay = (number) => (number % 2 ? 30 : 5);
    seen.renders = [];
    await remove('t2');
    await until(() => expect(view.text()).toBe('t1,t3,t4,t5 +'));
    for (const ids of seen.renders) expect(new Set(ids).size).toBe(ids.length);
    view.unmount();
  });

  it('refetch(feed) reloads every page and swaps once they are all in', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.revise('!');
    server.requests.length = 0;
    const held = gate();
    server.hold = (_number, variables) => (variables.after === 't2' ? held.promise : undefined);
    seen.renders = [];
    const done = refetch(seen.feed);
    // Page two is asked once page one is in, and held until the test has looked: the list
    // on screen stays as it was.
    await until(() => expect(server.requests.map((request) => request.variables.after)).toEqual([null, 't2']));
    await sleep(10);
    expect(view.text()).toBe('t1,t2,t3,t4 +');
    held.release();
    await done;
    await until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4! +'));
    expect(server.requests.map((request) => request.variables)).toEqual([{ first: 2, after: null }, { first: 2, after: 't2' }]);
    for (const ids of seen.renders) expect(ids.every((id) => id.endsWith('!')) || ids.every((id) => !id.endsWith('!'))).toBe(true);
    server.fail = 1;
    await expect(refetch(seen.feed)).rejects.toMatchObject({ name: 'QueryError' });
    expect(view.text()).toBe('t1!,t2!,t3!,t4! +');
    view.unmount();
  });
  // A feed whose render commits while a mutation's result is on its way: urql subscribes to its
  // pages in an effect after the commit, and the result can land in between. urql's document
  // cache lets go of the pages as it asks them again; they are asked once, for the mutation,
  // whether the result lands as the feed commits or once its pages are subscribed.
  it('a feed that commits while a mutation\'s result is on its way asks its pages once for it, before urql subscribes or after', async () => {
    const effects = view.effects!;
    const feedName = (through === 'previous' ? mirror(feedQuery) : feedQuery).name;
    let rename!: () => Promise<unknown>;
    function Renamer() {
      const mutation = startMutation();
      rename = () => mutation(renameMutation, 'renameTodo', { id: 't1', text: 'renamed' });
      return null;
    }
    /** Lets the held result go as the feed commits (`window`), or once the effects ran. */
    function Gate({ window, release, order }: { window: boolean; release: () => void; order: string[] }) {
      effects.useLayoutEffect(() => {
        order.push('commit');
        if (window) release();
      }, []);
      effects.useEffect(() => {
        order.push('effects');
        if (!window) release();
      }, []);
      return null;
    }
    const run = async (window: boolean) => {
      const server = createServer();
      const client = server.client();
      const log = requestLog(client);
      // Page one in the cache: shown, then let go of (another page of the app).
      view.render(app(client, [h(Feed, { key: 'feed' }), h(Renamer, { key: 'renamer' })]));
      await until(() => expect(view.text()).toBe('t1,t2 +'));
      view.render(app(client, [h(Renamer, { key: 'renamer' })]));
      await until(() => expect(view.text()).toBe(''));
      const result = gate();
      const order: string[] = [];
      const sent = server.requests.length;
      server.hold = (number) => (number === sent + 1 ? result.promise : undefined);
      log.clear();
      const done = rename().then(() => void order.push('answered'));
      await until(() => expect(server.requests).toHaveLength(sent + 1));
      // The server answers 5 ms after a request arrives at the earliest: past that, the held answer goes as the gate lets it.
      await sleep(10);
      view.render(app(client, [h(Feed, { key: 'again' }), h(Gate, { key: 'gate', window, release: result.release, order }), h(Renamer, { key: 'renamer' })]));
      await done;
      await until(() => expect(order).toContain('effects'));
      await until(() => expect(view.text()).toBe('renamed,t2 +'));
      await sleep(30);
      const outcome = { order, text: view.text(), asked: server.requests.slice(sent + 1).map((request) => request.operation), sent: log.sent.map((line) => line.replace(/ after \d+$/, '')) };
      log.stop();
      view.unmount();
      return outcome;
    };
    const early = await run(true);
    const late = await run(false);
    expect(early.order).toEqual(['commit', 'answered', 'effects']);
    expect(late.order).toEqual(['commit', 'effects', 'answered']);
    const { order: _early, ...inWindow } = early;
    const { order: _late, ...after } = late;
    expect(inWindow).toEqual(after);
    expect(after).toEqual({ text: 'renamed,t2 +', asked: [feedName], sent: ['mutation renameTodo (call)', `page ${feedName} (mutation: renameTodo)`] });
  });

  // A refresh's pages settle only with answers to requests sent after the client's last
  // mutation event as of the refresh (see ledger.ts): a refresh on its way, a mutation that
  // settles, a refresh again, and the answers arrive oldest first. The screen ends on the
  // newest, and each awaited refetch(feed) resolves with the rows after the mutation.
  it('refetch(feed) after a mutation settles with answers to requests sent after it, the older answer arriving first', async () => {
    const server = createServer();
    server.asArrived = true;
    let rename!: () => Promise<unknown>;
    function Renamer() {
      const mutation = startMutation();
      rename = () => mutation(renameMutation, 'renameTodo', { id: 't1', text: 'renamed' });
      return null;
    }
    start(server, [h(Feed, { key: 'feed' }), h(Renamer, { key: 'renamer' })]);
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    const feed = seen.feed!;
    // Page one's requests wait for the test, in the order they arrive.
    const held: ReturnType<typeof gate>[] = [];
    server.hold = (_number, variables) => {
      if (variables.after !== null) return undefined;
      held.push(gate());
      return held.at(-1)!.promise;
    };
    // What page one's answers held when each refetch resolved (the screen renders after).
    const answered: string[] = [];
    const settled: string[] = [];
    const before = refetch(feed).then(() => settled.push(`before: ${answered.join(' ')}`));
    await until(() => expect(held).toHaveLength(1));
    // The server renames t1 after page one's request read the list: its answer is from before.
    await rename();
    const after = refetch(feed).then(() => settled.push(`after: ${answered.join(' ')}`));
    await until(() => expect(held).toHaveLength(2));
    answered.push('older');
    held[0]!.release();
    await sleep(30);
    expect(settled).toEqual([]);
    answered.push('newer');
    held[1]!.release();
    await Promise.all([before, after]);
    expect(settled.sort()).toEqual(['after: older newer', 'before: older newer']);
    await until(() => expect(view.text()).toBe('renamed,t2,t3,t4 +'));
    await sleep(30);
    expect(view.text()).toBe('renamed,t2,t3,t4 +');
    expect(held).toHaveLength(2);
  });

  it('coalesces overlapping refetches of every loaded page', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    const target = seen.feed!;
    server.requests.length = 0;
    server.delay = () => 40;
    const first = refetch(target);
    await quiet();
    const second = refetch(target);
    await Promise.all([first, second]);
    expect(server.requests.map(({ variables }) => variables.after)).toEqual([null, 't2']);
  });

  it('refetches an offset feed from scratch after a prefix insertion', async () => {
    const server = createServer();
    start(server, h(List, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.todos.unshift({ id: 't0', text: 't0' });
    server.delay = (_number, vars) => vars.offset === 0 ? 2 : 80;
    seen.renders = [];
    await refetch(seen.feed);
    await until(() => expect(view.text()).toBe('t0,t1,t2,t3 +'));
    expect(seen.renders.every((ids) => new Set(ids).size === ids.length)).toBe(true);
  });

  it('an offset feed shows a row once when the server adds one between its pages, and asks for its pages again', async () => {
    const server = createServer();
    start(server, h(List, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.todos.unshift({ id: 't0', text: 't0' });
    server.requests.length = 0;
    seen.renders = [];
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t0,t1,t2,t3 +'));
    // Offsets 2-3 brought t2 again: shown once, where page one has it, until the pages are in again.
    expect([...new Set(seen.renders.map((ids) => ids.join(',')))].filter((ids) => ids !== 't1,t2')).toEqual(['t1,t2,t3', 't0,t1,t2,t3']);
    expect(server.requests.map(({ variables }) => variables.offset)).toEqual([2, 0, 2]);
  });

  it('an offset feed that asks for one more than it shows has the extra one in both pages, and asks for nothing again', async () => {
    const server = createServer();
    function Ahead() {
      const feed = startPages<Todo[]>(
        listQuery,
        (offset = 0) => [{ offset, limit: 3 }, offset],
        (query) => (query as { todoList: Todo[] }).todoList,
        (page, offset) => ((page as Todo[]).length > 2 ? (offset as number) + 2 : undefined),
      );
      seen.feed = feed as Pages<unknown>;
      // One more than shown: a next page exists only when the extra one came back.
      const ids = feed.pages.flatMap((page) => page.slice(0, 2)).map((todo) => todo.text);
      seen.renders.push(ids);
      return h('p', null, `${ids.join(',')}${feed.hasMore ? ' +' : ''}${isStale(feed) ? ' (stale)' : ''}`);
    }
    start(server, h(Ahead, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.requests.length = 0;
    seen.renders = [];
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    await sleep(50);
    expect(view.text()).toBe('t1,t2,t3,t4 +');
    expect(server.requests.map(({ variables }) => variables.offset)).toEqual([2]);
    expect(seen.renders.every((ids) => ids.join(',').startsWith('t1,t2'))).toBe(true);
  });

  it('a cursor feed shows a row once when it moved between its pages, and asks for its pages again', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    // t1 moves behind t2: the page after t2 starts with it.
    server.todos.splice(0, 2, server.todos[1]!, server.todos[0]!);
    server.requests.length = 0;
    seen.renders = [];
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t2,t1,t3,t4 +'));
    expect([...new Set(seen.renders.map((ids) => ids.join(',')))].filter((ids) => ids !== 't1,t2')).toEqual(['t1,t2,t3', 't2,t1,t3,t4']);
    expect(server.requests.map(({ variables }) => variables.after)).toEqual(['t2', null, 't1']);
  });

  it('handles the next cursor disappearing while loading more', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.delay = (_number, vars) => vars.after === null ? 5 : 90;
    const more = seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 + …'));
    server.todos.length = 1;
    await refetch(seen.feed);
    await more;
    await until(() => expect(view.text()).toBe('t1'));
  });

  it('retires old pages after they shrink to zero', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.todos.length = 0;
    await refetch(seen.feed);
    await until(() => expect(view.text()).toBe(''));
    expect(seen.feed!.pages).toHaveLength(1);
    expect(seen.feed!.hasMore).toBe(false);
  });

  it('keeps a failed later offset refetch from showing duplicate items', async () => {
    const server = createServer();
    start(server, h(List, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.todos.shift();
    server.requests.length = 0;
    server.delay = (_number, vars) => vars.offset === 0 ? 5 : 80;
    seen.renders = [];
    const refreshed = refetch(seen.feed).then(() => undefined, (reason: CombinedError) => reason);
    await until(() => expect(server.requests.some(({ variables }) => variables.offset === 2)).toBe(true));
    server.fail = 1;
    expect(await refreshed).toMatchObject({ name: 'QueryError' });
    await sleep(50);
    expect(seen.renders.filter((ids) => new Set(ids).size !== ids.length)).toEqual([]);
    // The list on screen stays, all of it, and the next refetch brings the new one.
    expect(view.text()).toBe('t1,t2,t3,t4 +');
    await refetch(seen.feed);
    await until(() => expect(view.text()).toBe('t2,t3,t4,t5 +'));
  });

  it('keeps the list when the cache refreshes a later page and it fails, sets error, and loadMore retries', async () => {
    const server = createServer();
    let remove!: (id: string) => Promise<unknown>;
    function Remover() {
      const mutation = startMutation();
      remove = (id) => mutation(removeMutation, 'removeTodo', { id });
      return null;
    }
    start(server, [h(List, { key: 'list' }), h(Remover, { key: 'remover' })]);
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.delay = (_number, variables) => (variables.offset === 0 ? 5 : 30);
    server.failIf = (variables) => variables.offset === 2;
    seen.renders = [];
    await remove('t1');
    await until(() => expect(seen.feed!.error?.message).toContain('The server is down'));
    await sleep(30);
    expect(view.text()).toBe('t1,t2,t3,t4 +');
    expect(seen.renders.filter((ids) => new Set(ids).size !== ids.length)).toEqual([]);
    server.failIf = () => false;
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t2,t3,t4,t5 +'));
    expect(seen.feed!.error).toBeUndefined();
  });

  it('a refetch of pages with partial data rejects and keeps the list', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.revise('!');
    server.partialFailure = true;
    await expect(refetch(seen.feed)).rejects.toMatchObject({ name: 'QueryError' });
    await sleep(30);
    expect(view.text()).toBe('t1,t2,t3,t4 +');
    server.partialFailure = false;
    await refetch(seen.feed);
    await until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4! +'));
  });

  it('a first load with partial data throws to the error boundary, naming the operation and the field', async () => {
    const server = createServer();
    server.partialFailure = true;
    start(server, h(Todos, { limit: 3 }));
    await until(() => expect(view.text()).toBe('error: TodosQuery failed at todos.0.text: Text resolver failed (and 1 more error)'));
  });

  // A response with neither data nor errors (`{ "data": null }`): never handed out as data.
  const emptyFirst = (server: ReturnType<typeof createServer>, count: { left: number }) =>
    new Client({
      url: 'http://localhost/graphql',
      exchanges: [cacheExchange, fetchExchange],
      preferGetMethod: false,
      fetch: async (...args: Parameters<typeof fetch>) => {
        const body = JSON.parse(String(args[1]?.body)) as { operationName: string };
        if (body.operationName === 'TodosQuery' && count.left > 0) {
          count.left--;
          return Response.json({ data: null });
        }
        return server.fetch(...args);
      },
    });

  it('a first load answered with neither data nor errors throws to the error boundary', async () => {
    const server = createServer();
    const count = { left: Number.POSITIVE_INFINITY };
    view.render(app(emptyFirst(server, count), h(Todos, { limit: 2 })));
    await until(() => expect(view.text()).toBe('error: TodosQuery failed: The response has neither data nor errors.'));
    count.left = 0;
    view.reset();
    await until(() => expect(view.text()).toBe('t1,t2'));
  });

  it('a refresh answered with neither data nor errors keeps what is on screen', async () => {
    const server = createServer();
    const count = { left: 0 };
    view.render(app(emptyFirst(server, count), h(Todos, { limit: 2 })));
    await until(() => expect(view.text()).toBe('t1,t2'));
    count.left = 1;
    server.revise('!');
    await refetch(seen.query).catch(() => undefined);
    await sleep(30);
    expect(view.text()).toBe('t1,t2');
    await refetch(seen.query);
    await until(() => expect(view.text()).toBe('t1!,t2!'));
  });

  it('a first load with partial data shows it with `partial: true`, and errorsOf returns its errors', async () => {
    const server = createServer();
    server.partialFailure = true;
    start(server, h(Todos, { limit: 3, partial: true }));
    await until(() => expect(view.text()).toBe(',t2,'));
    expect(errorsOf(seen.query).map((error) => [error.message, error.path])).toEqual([
      ['Text resolver failed', ['todos', 0, 'text']],
      ['Text resolver failed', ['todos', 2, 'text']],
    ]);
    // A refresh that fails keeps the data and its errors; one that succeeds clears them.
    server.fail = 1;
    await expect(refetch(seen.query)).rejects.toThrow('TodosQuery failed: The server is down');
    expect(errorsOf(seen.query)).toHaveLength(2);
    server.partialFailure = false;
    await refetch(seen.query);
    await until(() => expect(view.text()).toBe('t1,t2,t3'));
    expect(errorsOf(seen.query)).toEqual([]);
  });

  it('a mutation that rejects with partial data refetches the queries of its types (urql\'s document cache)', async () => {
    const server = createServer();
    server.mutationTextFailure = true;
    let remove!: () => Promise<unknown>;
    const artifact = { ...removeMutation, document: 'mutation RemoveMutation($id: ID!) { removeTodo(id: $id) { __typename id text } }' };
    function Remover() {
      const mutate = startMutation();
      remove = () => mutate(artifact, 'removeTodo', { id: 't1' });
      return null;
    }
    start(server, [h(Todos, { key: 'q', limit: 2 }), h(Remover, { key: 'm' })]);
    await until(() => expect(view.text()).toBe('t1,t2'));
    server.requests.length = 0;
    await expect(remove()).rejects.toThrow('Mutation text failed');
    await until(() => expect(view.text()).toBe('t2,t3'));
    expect(server.requests.map((request) => request.operation)).toEqual(['RemoveMutation', 'TodosQuery']);
  });

  it('a first page with partial data throws to the error boundary, like a query', async () => {
    const server = createServer();
    server.partialFailure = true;
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe(`error: Feed_feedPagesQuery failed at ${firstText}: Text resolver failed`));
  });

  it('a later page with partial data is a page that failed', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.partialFailure = true;
    server.todos[2] = { ...server.todos[2]!, text: 't3' };
    server.todos[0] = server.todos[2]!;
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 + !'));
  });

  it('pages with partial data show with `partial: true`, and errorsOf returns their errors', async () => {
    const server = createServer();
    server.partialFailure = true;
    start(server, h(Feed, { partial: true }));
    await until(() => expect(view.text()).toBe(',t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe(',t2,,t4 +'));
    expect(errorsOf(seen.feed).map((error) => error.path?.join('.'))).toEqual([firstText, firstText]);
  });

  it('a first page without data goes to the error boundary', async () => {
    const server = createServer();
    server.fail = 1;
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toContain('error: Feed_feedPagesQuery failed: The server is down'));
  });

  it('keeps an offset feed contiguous if loadMore overlaps a refetch', async () => {
    const server = createServer();
    start(server, h(List, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.requests.length = 0;
    const earlier = gate();
    const before = server.responses;
    server.hold = (_number, vars) => vars.offset === 4 ? undefined : earlier.promise;
    seen.renders = [];
    const refreshed = refetch(seen.feed);
    await until(() => expect(server.requests).toHaveLength(1));
    const more = seen.feed!.loadMore();
    // The new page answers before the insertion. The two refetched pages
    // see the insertion, however long a render took in between.
    try {
      await until(() => expect(server.responses).toBe(before + 1));
      server.todos.unshift({ id: 't0', text: 't0' });
    } finally {
      earlier.release();
    }
    await Promise.all([refreshed, more]);
    await steady(() => {
      expect(seen.feed!.loading).toBe(false);
      expect(view.text()).toBe('t0,t1,t2,t3,t4,t5 +');
    }, 50);
    expect(seen.renders.filter((ids) => new Set(ids).size !== ids.length)).toEqual([]);
  });
  it('keeps the previous query data on a refetch with partial GraphQL errors', async () => {
    const server = createServer();
    start(server, h(Todos, { limit: 2 }));
    await until(() => expect(view.text()).toBe('t1,t2'));
    server.revise('!');
    server.partialFailure = true;
    await expect(refetch(seen.query)).rejects.toMatchObject({ name: 'QueryError' });
    await sleep(50);
    expect(view.text()).toBe('t1,t2');
  });

  for (const [name, Component, key, first, third] of [['offset', List, 'offset', 0, 4], ['cursor', Feed, 'after', null, 't4']] as const) {
    it(`loadMore during a refetch resolves once its page is shown (${name} feed)`, async () => {
      const server = createServer();
      start(server, h(Component, null));
      await until(() => expect(view.text()).toBe('t1,t2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
      server.requests.length = 0;
      const earlier = gate();
      const before = server.responses;
      server.hold = (_number, vars) => vars[key] === third ? undefined : earlier.promise;
      const refreshed = refetch(seen.feed);
      await until(() => expect(server.requests.some(({ variables }) => variables[key] === first)).toBe(true));
      let shown: string | undefined;
      const more = seen.feed!.loadMore().then(() => void (shown = view.text()));
      try {
        await until(() => expect(server.responses).toBe(before + 1));
        expect(server.requests.some(({ variables }) => variables[key] === third)).toBe(true);
        // The third page answered, but the refetched pages before it are not in yet.
        await steady(() => {
          expect(shown).toBeUndefined();
          expect(seen.feed!.loading).toBe(true);
        }, 40);
      } finally {
        earlier.release();
      }
      await Promise.all([more, refreshed]);
      await until(() => expect(view.text()).toBe('t1,t2,t3,t4,t5,t6 +'));
      expect(seen.feed!.loading).toBe(false);
    });
  }

  it('loadMore during a refetch that fails resolves with the list as it was', async () => {
    const server = createServer();
    start(server, h(List, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    const earlier = gate();
    const before = server.responses;
    server.hold = (_number, vars) => vars.offset === 0 ? earlier.promise : undefined;
    server.failIf = (vars) => vars.offset === 0;
    const refreshed = refetch(seen.feed).then(() => 'resolved', () => 'rejected');
    const more = seen.feed!.loadMore();
    try {
      await until(() => expect(server.responses).toBe(before + 1));
    } finally {
      earlier.release();
    }
    expect(await refreshed).toBe('rejected');
    await more;
    expect(view.text()).toBe('t1,t2 +');
  });

  it('a refetch that overlaps loadMore asking again for a shown page that failed rejects when that page fails again', async () => {
    const server = createServer();
    start(server, h(List, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.partialFailure = true;
    await expect(refetch(seen.feed)).rejects.toMatchObject({ name: 'QueryError' });
    expect(view.text()).toBe('t1,t2,t3,t4 +');
    server.delay = () => 30;
    const more = seen.feed!.loadMore().then(() => 'settled');
    const refreshed = refetch(seen.feed).then(() => 'resolved', () => 'rejected');
    expect(await Promise.all([more, refreshed])).toEqual(['settled', 'rejected']);
    expect(view.text()).toMatch(/^t1,t2,t3,t4 \+/);
  });

  // A page answered with neither data nor errors failed like any other: one request, the
  // list as it was, `feed.error`, and the next `loadMore()` or `refetch(feed)` asks again.
  for (const cacheName of ['document cache', 'Graphcache'] as const) {
    const clientOf = (server: ReturnType<typeof createServer>) => server.client(cacheName === 'Graphcache' ? graphcache() : true);
    const pageRequests = (server: ReturnType<typeof createServer>) => server.requests.filter(({ operation }) => operation === 'Feed_feedPagesQuery').map(({ variables }) => variables.after ?? null);

    it(`${cacheName}: a later page answered with neither data nor errors is asked once, shows feed.error, and loadMore() asks again`, async () => {
      const server = createServer();
      let empty = true;
      server.emptyIf = (variables) => empty && variables.after === 't2';
      seen.renders = [];
      view.render(app(clientOf(server), h(Feed, null)));
      await until(() => expect(view.text()).toBe('t1,t2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('t1,t2 + !'));
      await sleep(30);
      expect(view.text()).toBe('t1,t2 + !');
      expect(pageRequests(server)).toEqual([null, 't2']);
      empty = false;
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
      expect(pageRequests(server)).toEqual([null, 't2', 't2']);
    });

    for (const which of ['page one', 'page two'] as const) {
      it(`${cacheName}: a refetch whose ${which} is answered with neither data nor errors keeps the list and rejects`, async () => {
        const server = createServer();
        seen.renders = [];
        view.render(app(clientOf(server), h(Feed, null)));
        await until(() => expect(view.text()).toBe('t1,t2 +'));
        await seen.feed!.loadMore();
        await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
        const before = pageRequests(server).length;
        let empty = true;
        server.emptyIf = (variables) => empty && (which === 'page one' ? variables.after == null : variables.after === 't2');
        const refreshed = refetch(seen.feed).then(() => 'resolved', (error: Error) => error.message);
        // During refetch(feed) its promise rejects instead of setting feed.error.
        expect(await refreshed).toContain('neither data nor errors');
        expect(view.text()).toBe('t1,t2,t3,t4 +');
        await until(() => expect(pageRequests(server).slice(before)).toEqual(which === 'page one' ? [null] : [null, 't2']));
        await sleep(30);
        // Asked once: the failure stops the chain until someone asks again.
        expect(pageRequests(server).slice(before)).toEqual(which === 'page one' ? [null] : [null, 't2']);
        empty = false;
        await refetch(seen.feed);
        await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
      });
    }
  }

  // A refresh the feed starts by itself (its pages overlapped) that fails shows in
  // `feed.error`, and `refetch(feed)` asks again. A `refetch(feed)` that joins it while it
  // runs makes it its own: the failure rejects that call instead, as for its own refetch.
  for (const cacheName of ['document cache', 'Graphcache'] as const) {
    for (const joined of [false, true]) {
      it(`${cacheName}: the refresh of overlapping pages that fails ${joined ? 'rejects the refetch(feed) that joined it' : 'shows in feed.error, and refetch(feed) asks again'}`, async () => {
        const server = createServer();
        let failing = false;
        server.failIf = (variables) => failing && variables.offset === 0;
        server.delay = (_number, variables) => (failing && variables.offset === 0 ? 60 : 5);
        function Errored() {
          const feed = startPages<Todo[]>(
            listQuery,
            (offset = 0) => [{ offset, limit: 2 }, offset],
            (query) => (query as { todoList: Todo[] }).todoList,
            (page, offset) => ((page as Todo[]).length === 2 ? (offset as number) + 2 : undefined),
          );
          seen.feed = feed as Pages<unknown>;
          return h('p', null, `${feed.pages.flat().map((todo) => todo.text).join(',')}${feed.error ? ` ! ${feed.error.message}` : ''}`);
        }
        view.render(app(server.client(cacheName === 'Graphcache' ? graphcache() : true), h(Errored, null)));
        await until(() => expect(view.text()).toBe('t1,t2'));
        // A todo ahead of the list: page two ([t2, t3]) overlaps page one.
        server.todos.unshift({ id: 't0', text: 't0' });
        failing = true;
        await seen.feed!.loadMore();
        await until(() => expect(isStale(seen.feed)).toBe(true));
        const refreshed = joined ? refetch(seen.feed).then(() => 'resolved', (error: Error) => `rejected: ${error.message}`) : undefined;
        await until(() => expect(isStale(seen.feed)).toBe(false), 1000);
        await sleep(20);
        if (joined) {
          expect(await refreshed).toMatch(/^rejected: .*The server is down/);
          expect(view.text()).toBe('t1,t2,t3');
        } else {
          // The list stays, each object once, and says that the refresh failed.
          expect(view.text()).toMatch(/^t1,t2,t3 ! .*The server is down/);
        }
        failing = false;
        await refetch(seen.feed);
        await until(() => expect(view.text()).toBe('t0,t1,t2,t3'));
      });
    }
  }

  // A page function that returns an object holding its list (or lists), or a list made of
  // its items: each object shows once, and pages that overlap are asked for again. The list
  // is found in the value by identity, and where it is not there as the data has it (a
  // `.map` to new objects), at the places the compiler says the pages operation selects lists.
  {
    const twoLists = artifact(
      'Two_twoPagesQuery',
      'query Two_twoPagesQuery($offset: Int!, $limit: Int!) { a: todoList(offset: $offset, limit: $limit) { __typename id text } ' +
        'b: todoList(offset: $offset, limit: $limit) { __typename id text } }',
    );
    type Lists = { todoList: Todo[]; a: Todo[]; b: Todo[] };
    const shapes: [name: string, query: OperationArtifact, page: (data: Lists, offset: number) => unknown, rows: (value: unknown) => Todo[][]][] = [
      ['{ list }', listQuery, (data) => ({ list: data.todoList }), (value) => [(value as { list: Todo[] }).list]],
      ['{ items, total }', listQuery, (data) => ({ items: data.todoList, total: data.todoList.length }), (value) => [(value as { items: Todo[] }).items]],
      ['a tuple', listQuery, (data, offset) => [data.todoList, offset], (value) => [(value as [Todo[], number])[0]]],
      ['a list made of its items (filter)', listQuery, (data) => data.todoList.filter(() => true), (value) => [value as Todo[]]],
      ['two lists', twoLists, (data) => ({ a: data.a, b: data.b }), (value) => [(value as { a: Todo[] }).a, (value as { b: Todo[] }).b]],
      ['new objects (map), at the lists the compiler names', { ...listQuery, lists: [['todoList']] }, (data) => data.todoList.map((todo) => ({ ...todo })), (value) => [value as Todo[]]],
    ];
    for (const cacheName of ['document cache', 'Graphcache'] as const) {
      for (const [shape, query, page, rows] of shapes) {
        it(`${cacheName}: a page function that returns ${shape} shows each object once and asks overlapping pages again`, async () => {
          const server = createServer();
          function Wrapped() {
            const feed = startPages<unknown>(
              { ...query, keys: { Todo: ['id'] } },
              (offset = 0) => [{ offset, limit: 2 }, offset],
              (data, offset) => page(data as Lists, offset as number),
              (value, offset) => (rows(value)[0]!.length === 2 ? (offset as number) + 2 : undefined),
            );
            seen.feed = feed as Pages<unknown>;
            const lists = feed.pages.map(rows);
            const text = lists[0]?.map((_, index) => lists.flatMap((pageLists) => pageLists[index]!).map((todo) => todo.text).join(',')).join('|');
            return h('p', null, `${text ?? ''}${feed.hasMore ? ' +' : ''}`);
          }
          view.render(app(server.client(cacheName === 'Graphcache' ? graphcache() : true), h(Wrapped, null)));
          const both = (text: string) => (query === twoLists ? `${text}|${text.replace(' +', '')}` : text);
          await until(() => expect(view.text()).toBe(query === twoLists ? 't1,t2|t1,t2 +' : 't1,t2 +'));
          // A todo ahead of the list: page two ([t2, t3]) overlaps page one.
          server.todos.unshift({ id: 't0', text: 't0' });
          const before = server.requests.length;
          await seen.feed!.loadMore();
          await until(() => expect(view.text()).toBe(query === twoLists ? 't0,t1,t2,t3|t0,t1,t2,t3 +' : 't0,t1,t2,t3 +'));
          expect(view.text()).not.toBe(both('t1,t2,t2,t3 +'));
          // Page two, then both pages again: the refresh of pages that overlap.
          expect(server.requests.slice(before).map(({ variables }) => variables.offset)).toEqual([2, 0, 2]);
        });
      }
    }
  }

  // `pollInterval` on a feed: every loaded page is asked for again on each tick, as after a
  // mutation, the list kept on screen meanwhile, each object once; never while `loadMore()`
  // or a refresh runs; a failure in `feed.error`, the next tick asking again; only while shown.
  for (const cacheName of ['document cache', 'Graphcache', 'without a cache'] as const) {
    const clientOf = (server: ReturnType<typeof createServer>) => server.client(cacheName === 'Graphcache' ? graphcache() : cacheName === 'document cache');
    function Polled({ interval }: { interval: number }) {
      const feed = startPages<Todo[]>(
        listQuery,
        (offset = 0) => [{ offset, limit: 2 }, offset],
        (query) => (query as { todoList: Todo[] }).todoList,
        (page, offset) => ((page as Todo[]).length === 2 ? (offset as number) + 2 : undefined),
        { pollInterval: interval },
      );
      seen.feed = feed as Pages<unknown>;
      const text = feed.pages.flat().map((todo) => todo.text).join(',');
      seen.renders.push(text.split(','));
      return h('p', null, `${text}${feed.error ? ' !' : ''}`);
    }
    const offsets = (server: ReturnType<typeof createServer>, from: number) => server.requests.slice(from).map(({ variables }) => variables.offset);

    it(`${cacheName}: pollInterval refreshes every loaded page, each object once, and stops when the feed is not shown`, async () => {
      const interval = 60_000;
      const ticks = heldTimers(interval / 2);
      try {
        const server = createServer();
        const client = clientOf(server);
        const log = requestLog(client);
        seen.renders = [];
        view.render(app(client, h(Polled, { interval })));
        await until(() => expect(view.text()).toBe('t1,t2'));
        await seen.feed!.loadMore();
        await until(() => expect(view.text()).toBe('t1,t2,t3,t4'));
        log.clear();
        server.revise('!');
        await ticks.until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4!'));
        // Every page a tick asks for, the first one too, is a refetch by the poll (not a mount).
        expect(log.filter((entry) => entry.outcome === 'network').map((entry) => [entry.reason, entry.cause?.name])).toContainEqual(['refetch', 'poll']);
        expect(log.filter((entry) => entry.outcome === 'network' && (entry.reason !== 'refetch' || entry.cause?.name !== 'poll'))).toEqual([]);
        // A row ahead of the list: the pages the poll brings are one list, each object once.
        server.todos.unshift({ id: 't0', text: 't0!' });
        await ticks.until(() => expect(view.text()).toBe('t0!,t1!,t2!,t3!'));
        expect(seen.renders.filter((items) => new Set(items).size !== items.length)).toEqual([]);
        expect(log.filter((entry) => entry.reason === 'refetch').every((entry) => (entry.cause as { name: string }).name === 'poll')).toBe(true);
        expect(log.some((entry) => entry.reason === 'refetch')).toBe(true);
        log.stop();
        // Not shown: its timer is gone once a poll that was on its way settled.
        await until(() => expect(ticks.pending()).toBe(1));
        view.unmount();
        expect(ticks.pending()).toBe(0);
      } finally {
        ticks.restore();
      }
    });

    it(`${cacheName}: pollInterval skips a tick while loadMore() runs, and a failed poll shows in feed.error until the next tick is in`, async () => {
      const interval = 60_000;
      const ticks = heldTimers(interval / 2);
      try {
        const server = createServer();
        seen.renders = [];
        view.render(app(clientOf(server), h(Polled, { interval })));
        await until(() => expect(view.text()).toBe('t1,t2'));
        // A slow second page: a tick while it loads sends nothing, and is set again.
        const second = gate();
        server.hold = (_number, variables) => (variables.offset === 2 ? second.promise : undefined);
        const before = server.requests.length;
        const more = seen.feed!.loadMore();
        await until(() => expect(offsets(server, before)).toEqual([2]));
        ticks.fire();
        expect(ticks.pending()).toBe(1);
        second.release();
        await more;
        await until(() => expect(view.text()).toBe('t1,t2,t3,t4'));
        expect(offsets(server, before)).toEqual([2]);
        // A failing poll: the list stays, with the error; the next one clears it.
        let failing = true;
        server.failIf = (variables) => failing && variables.offset === 0;
        await ticks.until(() => expect(view.text()).toBe('t1,t2,t3,t4 !'));
        server.revise('!');
        failing = false;
        await ticks.until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4!'));
      } finally {
        ticks.restore();
      }
    });

    it(`${cacheName}: pollInterval waits while the page is hidden, and refreshes at once on becoming visible after an interval`, async () => {
      const interval = 60_000;
      const ticks = heldTimers(interval / 2);
      try {
        const server = createServer();
        view.render(app(clientOf(server), h(Polled, { interval })));
        await until(() => expect(view.text()).toBe('t1,t2'));
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        const before = server.requests.length;
        // A tick while hidden sends nothing and sets no timer: becoming visible resumes the poll.
        ticks.fire();
        expect({ requests: server.requests.length - before, timers: ticks.pending() }).toEqual({ requests: 0, timers: 0 });
        ticks.advance(interval);
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        document.dispatchEvent(new (globalThis as unknown as { Event: typeof Event }).Event('visibilitychange'));
        // An interval passed: the tick is due now, not after another interval.
        expect(ticks.pending()).toBe(0);
        await until(() => expect(server.requests.length).toBe(before + 1));
      } finally {
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        ticks.restore();
      }
    });

    // `feed.error.during` names the poll; `feed.retry()` refreshes once now, and the poll's
    // own ticks go on at their pace (no second timer).
    it(`${cacheName}: a failed poll says so in feed.error.during, and feed.retry() refreshes once now without a second timer`, async () => {
      // The poll's ticks are the test's to fire: each is counted, not timed.
      const interval = 60_000;
      const ticks = heldTimers(interval / 2);
      try {
        const server = createServer();
        const client = clientOf(server);
        view.render(app(client, h(Polled, { interval })));
        await until(() => expect(view.text()).toBe('t1,t2'));
        expect(ticks.pending()).toBe(1);
        let failing = true;
        server.failIf = (variables) => failing && variables.offset === 0;
        const log = requestLog(client);
        // A tick while the first page still settles (its subscription after the render) is
        // skipped and set again, as the poll's rules say: the next is fired until one asks.
        const before = server.requests.length;
        await until(() => {
          if (server.requests.length === before && ticks.pending()) ticks.fire();
          expect(view.text()).toBe('t1,t2 !');
        });
        expect(server.requests.length - before).toBe(1);
        expect(seen.feed!.error).toMatchObject({ name: 'FeedError', during: 'poll' });
        // The failed request, as the log names it: the poll's.
        expect(log.filter((entry) => entry.outcome === 'failed').map((entry) => [entry.reason, entry.cause?.name])).toEqual([['refetch', 'poll']]);
        await until(() => expect(ticks.pending()).toBe(1));
        failing = false;
        server.revise('!');
        log.clear();
        let requests = server.requests.length;
        await seen.feed!.retry();
        // The retry asked once, no tick fired, and the poll still waits on its one timer.
        expect({ requests: server.requests.length - requests, ticks: ticks.pending() }).toEqual({ requests: 1, ticks: 1 });
        await until(() => expect(view.text()).toBe('t1!,t2!'));
        expect(seen.feed!.error).toBeUndefined();
        expect(log.filter((entry) => entry.outcome === 'network').map((entry) => [entry.reason, entry.cause?.name])).toEqual([['refetch', 'retry']]);
        // One tick from here: one request, the poll's, and its one timer again after it.
        log.clear();
        requests = server.requests.length;
        ticks.fire();
        await until(() => expect(log.filter((entry) => entry.outcome === 'network').map((entry) => [entry.reason, entry.cause?.name])).toEqual([['refetch', 'poll']]));
        await until(() => expect(ticks.pending()).toBe(1));
        expect(server.requests.length - requests).toBe(1);
        log.stop();
        // Nothing failed: retry() does nothing.
        requests = server.requests.length;
        await seen.feed!.retry();
        expect({ requests: server.requests.length - requests, ticks: ticks.pending() }).toEqual({ requests: 0, ticks: 1 });
        view.unmount();
        expect(ticks.pending()).toBe(0);
      } finally {
        ticks.restore();
      }
    });

    // A poll runs and `loadMore()` is called: the poll's page fails. The error names the
    // poll (the request that failed); `loadMore()` resolves with the list as it was; and
    // `retry()` does the refresh again, not the `loadMore()`.
    it(`${cacheName}: a poll that fails while loadMore() waits on it: feed.error names the poll, and retry() refreshes`, async () => {
      // The poll's ticks are the test's to fire: no tick comes between the failure and `retry()`.
      const interval = 60_000;
      const ticks = heldTimers(interval / 2);
      try {
        const server = createServer();
        const client = clientOf(server);
        view.render(app(client, h(Polled, { interval })));
        await until(() => expect(view.text()).toBe('t1,t2'));
        let failing = true;
        const answer = gate();
        server.hold = (_number, variables) => (variables.offset === 0 ? answer.promise : undefined);
        server.failIf = (variables) => failing && variables.offset === 0;
        // The poll's request is on its way (a tick while the first page still settles is skipped and set again).
        const before = server.requests.length;
        await until(() => {
          if (server.requests.length === before && ticks.pending()) ticks.fire();
          expect(server.requests.length).toBe(before + 1);
        });
        const log = requestLog(client);
        const more = seen.feed!.loadMore().then(() => 'resolved');
        answer.release();
        expect(await more).toBe('resolved');
        await until(() => expect(view.text()).toBe('t1,t2 !'));
        expect(seen.feed!.error?.during).toBe('poll');
        failing = false;
        server.hold = () => undefined;
        log.clear();
        await seen.feed!.retry();
        // The refresh again, from page one, of the pages the feed has: page two too when its
        // request went out before the poll failed (Preact sends it at once), never as a `page`.
        await until(() => expect(view.text(), log.lines.join('\n')).toMatch(/^t1,t2(,t3,t4)?$/));
        expect(seen.feed!.error).toBeUndefined();
        const retried = log.filter((entry) => entry.cause?.name === 'retry');
        expect(retried.map((entry) => entry.variables.offset)).toEqual([0]);
        expect(log.filter((entry) => entry.reason === 'page')).toEqual([]);
        log.stop();
        view.unmount();
      } finally {
        ticks.restore();
      }
    });
  }

  // `feed.error.during` and `feed.retry()` for a page `loadMore()` asked for, and for a page the cache asked again.
  it('a failed loadMore() says so in feed.error.during, and feed.retry() asks for that page again', async () => {
    const server = createServer();
    const client = start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    const log = requestLog(client);
    server.fail = 1;
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 + !'));
    expect(seen.feed!.error).toMatchObject({ name: 'FeedError', during: 'page' });
    expect(seen.feed!.error?.message).toContain('The server is down');
    expect(log.filter((entry) => entry.outcome === 'failed').map((entry) => entry.reason)).toEqual(['page']);
    log.clear();
    await seen.feed!.retry();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    expect(seen.feed!.error).toBeUndefined();
    expect(log.filter((entry) => entry.outcome === 'network').map((entry) => [entry.reason, entry.variables.after])).toEqual([['page', 't2']]);
    log.stop();
    view.unmount();
  });

  it('a later page the cache asked again after a mutation fails: feed.error.during names why it was asked, and retry() asks it again', async () => {
    const server = createServer();
    let remove!: (id: string) => Promise<unknown>;
    function Remover() {
      const mutation = startMutation();
      remove = (id) => mutation(removeMutation, 'removeTodo', { id });
      return null;
    }
    const client = start(server, [h(List, { key: 'list' }), h(Remover, { key: 'remover' })]);
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.delay = (_number, variables) => (variables.offset === 0 ? 5 : 30);
    server.failIf = (variables) => variables.offset === 2;
    const log = requestLog(client);
    await remove('t1');
    await until(() => expect(seen.feed!.error?.message).toContain('The server is down'));
    // The reason the failed request was asked for, as the log has it.
    const failed = log.filter((entry) => entry.outcome === 'failed');
    expect(failed.map((entry) => entry.variables.offset)).toEqual([2]);
    expect(seen.feed!.error?.during).toBe(failed[0]!.reason);
    expect(['mutation', 'consistency', 'cache']).toContain(seen.feed!.error?.during);
    server.failIf = () => false;
    log.clear();
    await seen.feed!.retry();
    await until(() => expect(view.text()).toBe('t2,t3,t4,t5 +'));
    expect(seen.feed!.error).toBeUndefined();
    expect(log.filter((entry) => entry.cause?.name === 'retry' && entry.outcome === 'network').map((entry) => entry.variables.offset)).toEqual([2]);
    log.stop();
  });

  it('treats a partially failed later page as a failed loadMore', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.partialFailure = true;
    await seen.feed!.loadMore();
    await until(() => expect(seen.feed!.loading).toBe(false));
    await until(() => expect(view.text()).toBe('t1,t2 + !'));
    server.partialFailure = false;
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
  });

  it('recomputes the chain when a capture used in next changes', async () => {
    const server = createServer();
    function CappedList({ cap }: { cap: number }) {
      const feed = startPages<Todo[]>(
        listQuery,
        (offset = 0) => [{ offset, limit: 2 }, offset],
        (query) => (query as { todoList: Todo[] }).todoList,
        (page, offset) => ((page as Todo[]).length === 2 && (offset as number) + 2 < cap ? (offset as number) + 2 : undefined),
      );
      seen.feed = feed as Pages<unknown>;
      return h('p', null, `${feed.pages.flat().map((todo) => todo.text).join(',')}${feed.hasMore ? ' +' : ''}`);
    }
    const client = start(server, h(CappedList, { cap: 6 }));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    view.render(app(client, h(CappedList, { cap: 2 })));
    await until(() => expect(view.text()).toBe('t1,t2'));
  });


  it('settles an outstanding load on unmount', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.delay = () => 100;
    const pending = seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 + …'));
    view.unmount();
    await pending;
  });

  it('keeps a cursor feed contiguous if its next cursor changes while loading', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.delay = (_number, vars) => vars.after === 't2' ? 100 : 10;
    const pending = seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 + …'));
    server.todos.shift();
    await refetch(seen.feed);
    await pending;
    await until(() => expect(view.text()).toBe('t2,t3,t4,t5 +'));
    expect(seen.renders.filter((ids) => new Set(ids).size !== ids.length)).toEqual([]);
  });

  it('loads two identical feeds concurrently, then expands only the requested feed', async () => {
    const server = createServer();
    start(server, [h(Feed, { key: 'a' }), h(Feed, { key: 'b' })]);
    await until(() => expect(view.text()).toBe('t1,t2 +t1,t2 +'));
    expect(server.requests).toHaveLength(1);
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 +t1,t2,t3,t4 +'));
  });

  // Identical feeds mounting together share the first page's request: a call site never
  // starts a request again for what it asked for before the result came in. A request
  // that starts over when another reader takes the result would loop.
  for (const cache of [true, false]) {
    for (const layout of ['one boundary', 'separate boundaries'] as const) {
      for (const count of [2, 3]) {
        for (const strict of view.StrictMode ? [false, true] : [false]) {
          it(`mounts ${count} identical feeds, ${cache ? 'with' : 'without'} a cache, under ${layout}${strict ? ', in StrictMode' : ''}`, async () => {
            const server = createServer();
            const feeds = Array.from({ length: count }, (_, index) =>
              layout === 'one boundary' ? h(Feed, { key: String(index) }) : boundary(String(index), h(Feed, null)),
            );
            const tree = app(server.client(cache), feeds);
            view.render(strict ? h(view.StrictMode, null, tree) : tree);
            await until(() => expect(view.text()).toBe('t1,t2 +'.repeat(count)));
            await sleep(50);
            const mounted = server.requests.length;
            await until(() => expect(view.text()).toBe('t1,t2 +'.repeat(count)));
            await quiet();
            expect(view.text()).toBe('t1,t2 +'.repeat(count));
            expect(server.requests).toHaveLength(mounted);
            // The request the feeds suspend on, with a cache or without: without one, page one
            // is held as the first render received it (see `open` in pages.ts), not asked again.
            expect(mounted).toBe(1);
          });
        }
      }
    }
  }

  if (view.StrictMode) it('keeps pages mounted and refetchable under React StrictMode', async () => {
    const server = createServer();
    start(server, h(view.StrictMode, null, h(Feed, null)));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.revise('!');
    await refetch(seen.feed);
    await until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4! +'));
  });

  it('waits for the fresh feed result using cache-and-network', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.revise('!');
    server.requests.length = 0;
    const held = gate();
    server.hold = () => held.promise;
    const pending = refetch(seen.feed, { requestPolicy: 'cache-and-network' });
    // Page one's answer is held until the test has looked: the list stays as it was.
    await until(() => expect(server.requests.length).toBe(1));
    await sleep(10);
    expect(view.text()).toBe('t1,t2,t3,t4 +');
    held.release();
    await pending;
    await until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4! +'));
    expect(server.requests.map(({ variables }) => variables.after)).toEqual([null, 't2']);
  });

  if (view.transition) it('refetches the query currently committed during a pending React transition', async () => {
    const server = createServer();
    const client = start(server, h(Todos, { limit: 2 }));
    await until(() => expect(view.text()).toBe('t1,t2'));
    const current = seen.query;
    server.requests.length = 0;
    server.delay = (_number, vars) => (vars.limit === 3 ? 200 : 10);
    view.transition!(() => view.render(app(client, h(Todos, { limit: 3 }))));
    await until(() => expect(server.requests.map(({ variables }) => variables.limit)).toEqual([3]));
    expect(view.text()).toBe('t1,t2');
    await refetch(current);
    expect(server.requests.map(({ variables }) => variables.limit)).toEqual([3, 2]);
  });

  if (view.transition) it('refetches the feed currently committed during a pending React transition', async () => {
    const server = createServer();
    const client = start(server, h(Feed, { prefix: 't' }));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    const current = seen.feed!;
    server.requests.length = 0;
    server.delay = (_number, vars) => vars.prefix === 't1' ? 200 : 10;
    view.transition!(() => view.render(app(client, h(Feed, { prefix: 't1' }))));
    await until(() => expect(server.requests.map(({ variables }) => variables.prefix)).toEqual(['t1']));
    expect(view.text()).toBe('t1,t2 +');
    await refetch(current);
    expect(server.requests.map(({ variables }) => variables.prefix)).toEqual(['t1', 't']);
  });

  // The transition changes only what the second callback captures, so the feed stays the
  // same; the callbacks of the render that has not committed must not reach it.
  if (view.transition) it('refetches a feed with the callbacks committed while a transition changing them is pending', async () => {
    const server = createServer();
    const client = server.client();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let ready = false;
    let narrowRenders = 0;
    function Sibling({ narrow }: { narrow: boolean }) {
      if (narrow && !ready) throw held;
      return null;
    }
    function Capped({ narrow }: { narrow: boolean }) {
      if (narrow) narrowRenders++;
      const feed = startPages<Todo[]>(
        listQuery,
        (offset = 0) => [{ offset, limit: 2 }, offset],
        (query) => (query as { todoList: Todo[] }).todoList,
        (page, offset) => (!narrow && (page as Todo[]).length === 2 ? (offset as number) + 2 : undefined),
      );
      seen.feed = feed as Pages<unknown>;
      return h('p', null, feed.pages.flat().map((todo) => todo.text).join(','));
    }
    const tree = (narrow: boolean) => app(client, [h(Capped, { key: 'feed', narrow }), h(Sibling, { key: 'sibling', narrow })]);
    view.render(tree(false));
    await until(() => expect(view.text()).toBe('t1,t2'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4'));
    const committed = seen.feed;
    server.requests.length = 0;
    view.transition!(() => view.render(tree(true)));
    await until(() => expect(narrowRenders).toBeGreaterThan(0));
    expect(view.text()).toBe('t1,t2,t3,t4');
    server.revise('!');
    try {
      await refetch(committed);
      await until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4!'));
      expect(server.requests.map(({ variables }) => variables.offset)).toEqual([0, 2]);
    } finally {
      ready = true;
      release();
    }
    // Once the transition commits, its callback cuts the list after the first page.
    await until(() => expect(view.text()).toBe('t1!,t2!'));
  });

  // `partial` is the committed render's: a transition that renders the feed with
  // `partial: true` and does not commit (a sibling suspends) leaves a refetch's answer with
  // errors a failure (the refetch rejects), the pages on screen kept.
  if (view.transition) it("a feed's partial option is the committed render's while a transition changing it is pending", async () => {
    const server = createServer();
    const client = server.client();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let ready = false;
    let partialRenders = 0;
    // Its text says when the transition committed: the render with `partial: true` is on screen.
    function Sibling({ partial }: { partial: boolean }) {
      if (partial && !ready) throw held;
      return partial ? h('i', null, ' (partial)') : null;
    }
    function Partial({ partial }: { partial: boolean }) {
      if (partial) partialRenders++;
      return h(Feed, { partial });
    }
    const tree = (partial: boolean) => app(client, [h(Partial, { key: 'feed', partial }), h(Sibling, { key: 'sibling', partial })]);
    view.render(tree(false));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    const committed = seen.feed;
    view.transition!(() => view.render(tree(true)));
    await until(() => expect(partialRenders).toBeGreaterThan(0));
    server.partialFailure = true;
    const log = requestLog(client);
    try {
      await expect(refetch(committed)).rejects.toThrow();
      // The answer (with its error) is in, and the transition is still pending: the pages stay.
      await until(() => expect(log.map((entry) => [entry.reason, entry.outcome])).toEqual([['refetch', 'network']]));
      expect({ text: view.text(), partialRenders: partialRenders > 0 }).toEqual({ text: 't1,t2 +', partialRenders: true });
    } finally {
      log.stop();
      ready = true;
      release();
    }
    // Committed, it holds: the answer's data shows with its errors.
    await until(() => expect(view.text()).toBe('t1,t2 + (partial)'));
    await refetch(seen.feed);
    await until(() => expect(view.text()).toBe(',t2 + (partial)'));
  });

  const clients = [
    ['document cache', (server: ReturnType<typeof createServer>) => server.client()],
    ['Graphcache', (server: ReturnType<typeof createServer>) => server.client(graphcache())],
    ['without a cache', (server: ReturnType<typeof createServer>) => server.client(false)],
  ] as const;

  // A component that suspends on its first load starts its operation more than once (a
  // render that suspends starts over; tactiql reads the cache first): the log shows one
  // request, and marks each other entry for what it was. Without a cache too: a feed's page
  // one, which the render's request brought, hears of later answers instead of subscribing.
  for (const [cacheName, makeClient] of clients) {
    for (const [name, Component] of [['offset feed', List], ['cursor feed', Feed], ['query', Todos]] as const) {
      it(`${cacheName}, ${name}: the request log of a first load under Suspense shows one request`, async () => {
        const server = createServer();
        const client = makeClient(server);
        const log = requestLog(client);
        try {
          view.render(view.StrictMode ? h(view.StrictMode, null, app(client, h(Component, { limit: 2 }))) : app(client, h(Component, { limit: 2 })));
          await until(() => expect(view.text()).toBe(name === 'query' ? 't1,t2' : 't1,t2 +'));
          await sleep(30);
          expect(server.requests.length, log.lines.join('\n')).toBe(1);
          const kind = name === 'query' ? 'query' : 'page';
          expect(log.filter((entry) => entry.outcome === 'network').map(lineOf)).toEqual([expect.stringMatching(new RegExp(`^${kind} \\w+ \\(mount\\)$`))]);
          // Every other entry says what it was: no entry is left without an outcome.
          expect(log.filter((entry) => entry.outcome === undefined || entry.outcome === 'failed')).toEqual([]);
          expect(log.sent).toHaveLength(1);
        } finally {
          log.stop();
        }
      });
    }
  }

  // Without a cache, page one the render's request brought is not subscribed to (that would
  // send it again): what is asked for it later reaches it all the same.
  for (const strict of view.StrictMode ? [false, true] : [false]) {
    it(`without a cache${strict ? ', in StrictMode' : ''}: a feed's refetch reaches page one, and a remount asks once`, async () => {
      const server = createServer();
      const client = server.client(false);
      const tree = () => app(client, h(Feed, null));
      view.render(strict ? h(view.StrictMode, null, tree()) : tree());
      await until(() => expect(view.text()).toBe('t1,t2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
      await sleep(30);
      expect(server.requests.map(({ variables }) => variables.after)).toEqual([null, 't2']);
      server.revise('!');
      await refetch(seen.feed);
      await until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4! +'));
      expect(server.requests.map(({ variables }) => variables.after)).toEqual([null, 't2', null, 't2']);
      view.unmount();
      server.requests.length = 0;
      server.revise('?');
      view.render(strict ? h(view.StrictMode, null, tree()) : tree());
      await until(() => expect(view.text()).toBe('t1?,t2? +'));
      await sleep(30);
      expect(server.requests).toHaveLength(1);
    });
  }

  // An error boundary that is reset, or a remount, is how an app recovers from a failed
  // first load: it must ask again, not show the old error.
  for (const [cacheName, makeClient] of clients) {
    for (const [name, Component] of [['offset feed', List], ['cursor feed', Feed], ['query', Todos]] as const) {
      it(`${cacheName}, ${name}: a remount after a failed first load asks again`, async () => {
        const server = createServer();
        const client = makeClient(server);
        server.fail = 1;
        // A failure is held for the renders of its moment (React may render again after
        // yielding); a remount after that asks again. Not held here once its hold has
        // started (a task after the render pass that got it).
        holdFailures(-1);
        view.render(app(client, h(Component, { limit: 2 })));
        await until(() => expect(view.text()).toContain('The server is down'));
        await failureHoldsStarted();
        view.unmount();
        view.render(app(client, h(Component, { limit: 2 })));
        await until(() => expect(view.text()).toBe(name === 'query' ? 't1,t2' : 't1,t2 +'));
        await sleep(50);
        expect(view.text()).toBe(name === 'query' ? 't1,t2' : 't1,t2 +');
        expect(server.failedResponses).toBe(1);
      });
    }
  }

  // A hand-written error boundary reset by the user asks again at once, however soon: a
  // failure is held only for the renders of its moment, not for a while.
  for (const [cacheName, makeClient] of clients) {
    for (const [name, Component] of [['offset feed', List], ['cursor feed', Feed], ['query', Todos]] as const) {
      for (const network of [false, true]) {
        const failure = network ? 'network error' : 'GraphQL error';
        it(`${cacheName}, ${name}: a hand-written boundary reset after a ${failure} asks again, and nothing is asked while the error shows`, async () => {
          const server = createServer();
          server.network = network;
          const client = makeClient(server);
          // Whatever releases the failure, it is not the time.
          holdFailures(60_000);
          server.fail = Infinity;
          view.render(app(client, h(Component, { limit: 2 })));
          await until(() => expect(view.text()).toContain('The server is down'));
          let asked = server.requests.length;
          await sleep(50);
          expect(server.requests.length).toBe(asked);
          // Still offline: the reset asks, and shows the new failure.
          view.reset();
          await until(() => expect(server.requests.length).toBeGreaterThan(asked));
          await until(() => expect(view.text()).toContain('The server is down'));
          asked = server.requests.length;
          await sleep(50);
          expect(server.requests.length).toBe(asked);
          server.fail = 0;
          view.reset();
          const expected = name === 'query' ? 't1,t2' : 't1,t2 +';
          await until(() => expect(view.text()).toBe(expected));
          await sleep(30);
          expect(view.text()).toBe(expected);
        });
      }
    }
  }

  it('a failed first load under a boundary with a sibling whose Suspense resolves later is asked again only after the reset', async () => {
    const server = createServer();
    const client = server.client();
    holdFailures(60_000);
    server.failIf = (variables) => variables.limit === 1;
    server.delay = (_, variables) => (variables.limit === 2 ? 40 : 5);
    const sibling = (limit: number) => h(Suspense, { key: limit, fallback: h('span', null, `loading ${limit}`) }, h(Todos, { limit }));
    view.render(h(bindings.Provider, { value: client }, h(Boundary, null, h('section', null, sibling(1), sibling(2)))));
    await until(() => expect(view.text()).toContain('The server is down'));
    await sleep(80);
    expect(view.text()).toContain('The server is down');
    const limits = () => server.requests.map(({ variables }) => variables.limit).filter((limit) => limit === 1);
    expect(limits()).toHaveLength(1);
    server.failIf = () => false;
    view.reset();
    await until(() => expect(view.text()).toBe('t1t1,t2'));
    expect(limits()).toHaveLength(2);
  });

  // Two boundaries: a cold navbar query, and a route query that fails while siblings commit
  // (the navbar's Suspense resolving, a ticking clock). A failed first load is held until
  // the user acts (a reset, a retry): no other component's render or commit asks again.
  for (const [cacheName, makeClient] of clients.slice(0, 2)) for (const kind of ['hand-written', 'QueryBoundary'] as const) {
    for (const navbarDelay of [1, 9, 40]) {
      it(`${cacheName}: a failed first load is asked again only after a ${kind} reset while siblings commit (navbar answers in ${navbarDelay} ms)`, async () => {
        const server = createServer();
        const client = makeClient(server);
        holdFailures(60_000);
        server.failIf = (variables) => variables.limit === 2;
        server.delay = (_, variables) => (variables.limit === 1 ? navbarDelay : 8);
        let tick: ((value: number) => void) | undefined;
        function Clock() {
          const [now, setNow] = view.hooks!.useState(0);
          tick = setNow;
          return h('i', null, now < 0 ? 'never' : '');
        }
        let ticks = 0;
        const clock = setInterval(() => tick?.(++ticks), 1);
        const QueryBoundary = (bindings as unknown as { QueryBoundary: unknown }).QueryBoundary;
        const boundary = (child: unknown) =>
          kind === 'QueryBoundary'
            ? h(QueryBoundary, { pending: h('span', null, 'loading'), fallback: (error: Error, retry: () => void) => h('p', null, h('button', { 'data-reset': '', onClick: retry }, `error: ${error.message}`)) }, child)
            : h(Boundary, null, h(Suspense, { fallback: h('span', null, 'loading') }, child));
        try {
          view.render(h(bindings.Provider, { value: client }, h(Suspense, { fallback: h('span', null, 'app') }, h('div', null, h(Clock, null), boundary(h(Todos, { limit: 1 })), boundary(h(Todos, { limit: 2 }))))));
          await until(() => expect(view.text()).toContain('The server is down'));
          await until(() => expect(view.text()).toContain('t1'));
          await sleep(60);
          const route = () => server.requests.filter(({ variables }) => variables.limit === 2);
          expect(route()).toHaveLength(1);
          expect(view.text()).toContain('The server is down');
          server.failIf = () => false;
          view.reset();
          await until(() => expect(view.text()).toBe('t1t1,t2'));
          expect(route()).toHaveLength(2);
        } finally {
          clearInterval(clock);
        }
      });
    }
  }

  // Two readers of one failing request under two boundaries: the first boundary showing the
  // failure (a commit) does not let it go for the second reader rendering after it.
  for (const [cacheName, makeClient] of clients.slice(0, 2)) for (const kind of ['hand-written', 'QueryBoundary'] as const) {
    it(`${cacheName}: a failed first load read under two ${kind} boundaries is asked once, and again only after a reset`, async () => {
      const server = createServer();
      const client = makeClient(server);
      holdFailures(60_000);
      server.failIf = (variables) => variables.limit === 2;
      const QueryBoundary = (bindings as unknown as { QueryBoundary: unknown }).QueryBoundary;
      const boundary = (child: unknown) =>
        kind === 'QueryBoundary'
          ? h(QueryBoundary, { pending: h('span', null, 'loading'), fallback: (error: Error, retry: () => void) => h('p', null, h('button', { 'data-reset': '', onClick: retry }, `error: ${error.message}`)) }, child)
          : h(Boundary, null, h(Suspense, { fallback: h('span', null, 'loading') }, child));
      view.render(h(bindings.Provider, { value: client }, h('div', null, boundary(h(Todos, { limit: 1 })), boundary(h(Todos, { limit: 2 })), boundary(h(Todos, { limit: 2 })))));
      await until(() => expect(view.text()).toBe('t1error: TodosQuery failed: The server is downerror: TodosQuery failed: The server is down'));
      await sleep(50);
      const route = () => server.requests.filter(({ variables }) => variables.limit === 2);
      expect(route()).toHaveLength(1);
      server.failIf = () => false;
      view.reset();
      await until(() => expect(view.text()).toBe('t1t1,t2error: TodosQuery failed: The server is down'));
      expect(route()).toHaveLength(2);
    });
  }

  // A mount with a network policy (after another query committed on the client: before, the
  // first render reads the cache, see Hydration) sends its request once: the mount uses the
  // result the suspended render waited for.
  for (const [cacheName, makeClient] of clients.slice(0, 2)) {
    for (const policy of ['network-only', 'cache-and-network'] as const) {
      for (const strict of view.StrictMode ? [false, true] : [false]) {
        it(`${cacheName}: a ${policy} query and feed mount with one request each${strict ? ', in StrictMode' : ''}`, async () => {
          const server = createServer();
          const client = makeClient(server);
          const wrap = (tree: unknown) => (strict ? h(view.StrictMode, null, tree) : tree);
          view.render(wrap(app(client, h(Todos, { limit: 1 }))));
          await until(() => expect(view.text()).toBe('t1'));
          view.render(wrap(app(client, h('div', null, h(Todos, { limit: 3, policy }), h(PolicyFeed, { policy })))));
          await until(() => expect(view.text()).toBe('t1,t2,t3t1,t2 +'));
          await sleep(60);
          expect(server.requests.filter(({ variables }) => variables.limit === 3)).toHaveLength(1);
          expect(server.requests.filter(({ operation }) => operation === 'Feed_feedPagesQuery')).toHaveLength(1);
          expect(view.text()).toBe('t1,t2,t3t1,t2 +');
          // A remount follows the policy: it asks again.
          view.render(wrap(app(client, h(Todos, { limit: 1 }))));
          await until(() => expect(view.text()).toBe('t1'));
          view.render(wrap(app(client, h(Todos, { limit: 3, policy }))));
          await until(() => expect(server.requests.filter(({ variables }) => variables.limit === 3)).toHaveLength(2));
          await sleep(30);
          expect(server.requests.filter(({ variables }) => variables.limit === 3)).toHaveLength(2);
        });
      }
    }
  }

  it('a loadMore queued behind a replacement page that fails settles, and the next loadMore asks again', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    // The refetched first page ends at t1 now: the second page is replaced by one after t1.
    server.todos.unshift({ id: 't0', text: 't0' });
    server.delay = (_, vars) => (vars.after === 't1' ? 60 : 5);
    server.failIf = (vars) => vars.after === 't1';
    const refreshing = refetch(seen.feed).then(() => 'ok', () => 'failed');
    await until(() => expect(server.requests.some(({ variables }) => variables.after === 't1')).toBe(true));
    const more = seen.feed!.loadMore();
    expect(await refreshing).toBe('failed');
    expect(await more.then(() => 'settled')).toBe('settled');
    server.failIf = () => false;
    const retry = seen.feed!.loadMore();
    expect(await retry.then(() => 'settled')).toBe('settled');
    await until(() => expect(view.text()).toBe('t0,t1,t2,t3 +'));
    expect(seen.feed!.loading).toBe(false);
    expect(server.requests.filter(({ variables }) => variables.after === 't1')).toHaveLength(2);
  });

  if (view.transition) it('a failed refetch of a query on screen while a transition renders other variables rejects and keeps the data', async () => {
    const server = createServer();
    const client = server.client();
    const held = new Promise<void>(() => {});
    function Sibling({ hold }: { hold: boolean }) {
      if (hold) throw held;
      return null;
    }
    const tree = (limit: number, hold = false) => app(client, [h(Todos, { key: 'query', limit }), h(Sibling, { key: 'sibling', hold })]);
    view.render(tree(2));
    await until(() => expect(view.text()).toBe('t1,t2'));
    const committed = seen.query;
    view.transition!(() => view.render(tree(3, true)));
    await until(() => expect((seen.query as { todos: Todo[] }).todos).toHaveLength(3));
    expect(view.text()).toBe('t1,t2');
    server.failIf = (vars) => vars.limit === 2;
    server.requests.length = 0;
    const result = await refetch(committed).then(() => 'resolved', (error: CombinedError) => error.name);
    await sleep(60);
    expect({ result, text: view.text(), requests: server.requests.map(({ variables }) => variables.limit) }).toEqual({
      result: 'QueryError',
      text: 't1,t2',
      requests: [2],
    });
  });

  it('refetch(feed) rejects on a result with an error even when it carries the data object the page has', async () => {
    const server = createServer();
    let last: unknown;
    // An exchange that answers a failure with the data it handed out last, the same object.
    const sameData = mapExchange({
      onResult(result) {
        if (result.operation.kind !== 'query') return result;
        if (result.error) return { ...result, data: last };
        last = result.data;
        return result;
      },
    });
    const client = new Client({ url: 'http://localhost/graphql', exchanges: [sameData, fetchExchange], fetch: server.fetch, preferGetMethod: false });
    // Refetched as soon as the page is on screen; in Preact before its effects ran (held to a
    // frame that never comes): a failure that carries the page's data rejects either way.
    const frames = view.frames?.();
    view.render(app(client, h(Feed, null)));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.fail = 1;
    const refreshed = refetch(seen.feed).then(() => 'resolved', () => 'rejected');
    expect(await refreshed).toBe('rejected');
    expect(view.text()).toBe('t1,t2 +');
    frames?.release();
  });
}
