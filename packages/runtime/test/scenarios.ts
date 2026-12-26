/**
 * The server, the artifacts and the helpers of the scenarios of queries and feeds (`scenarios/`):
 * a real GraphQL executor behind urql's document cache, which the test can slow down or fail.
 * Most of the runtime's tests use the server, `until`, `gate` and the `View` and `Bindings` here.
 */
import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
import { buildSchema, execute, introspectionFromSchema, parse } from 'graphql';
import { untilPasses, untilSteady } from '../../../vitest.shared.ts';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterCacheExchange, type OperationArtifact } from '../src/index.ts';
// Loading src/testing.ts installs every feature, as this module did before its scenarios moved out: test files that import only it rely on that.
import '../src/testing.ts';
import { mirrorWith } from './mirror.ts';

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
  effects?: {
    useLayoutEffect(effect: () => void, deps: readonly unknown[]): void;
    useEffect(effect: () => void, deps: readonly unknown[]): void;
  };
  /** `createContext`, `useContext` and `useState` of the framework. */
  hooks?: {
    createContext(value: unknown): unknown;
    useContext(context: unknown): unknown;
    useState<T>(value: T): [T, (value: T) => void];
  };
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
      const exchanges = [
        ...before,
        ...(cache === false ? [] : [cache === true ? cacheExchange : cache, afterCacheExchange()]),
        fetchExchange,
      ];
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
        pageInfo: {
          hasNextPage: start + first < list.length,
          endCursor: slice.at(-1)?.id ?? null,
          hasPreviousPage: start > 0,
          startCursor: slice[0]?.id ?? null,
        },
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
        pageInfo: {
          hasNextPage: false,
          endCursor: slice.at(-1)?.id ?? null,
          hasPreviousPage: start > 0,
          startCursor: slice[0]?.id ?? null,
        },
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
    const body = JSON.parse(String(init?.body)) as {
      query: string;
      operationName: string;
      variables?: Record<string, unknown>;
    };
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
        if (
          server.partialFailure &&
          info.parentType.name === 'Todo' &&
          info.fieldName === 'text' &&
          source === server.todos[0]
        ) {
          throw new Error('Text resolver failed');
        }
        if (
          server.partialFailure &&
          info.parentType.name === 'Todo' &&
          info.fieldName === 'text' &&
          source === server.todos[2]
        ) {
          throw new Error('Text resolver failed');
        }
        // Every todo costs its number, in the currency asked for.
        if (info.parentType.name === 'Todo' && info.fieldName === 'price')
          return `${String(source.id).slice(1)} ${String(args.currency)}`;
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
export const artifact = (name: string, document: string): OperationArtifact => ({
  kind: 'query',
  name,
  id: name,
  document,
  typenames: ['Todo'],
  ...(name.endsWith('PagesQuery') ? { keys: { Todo: ['id'] } } : {}),
});

/** A Graphcache that knows the schema: it hands out what it has of a query, marked `partial`, where the missing fields may be null. */
export const schemaGraphcache = () => graphcache({ schema: introspectionFromSchema(schema) });

/** What the compiler makes of `startQuery().todos({ limit })`, reading `text`. */
export const todosQuery = artifact(
  'TodosQuery',
  'query TodosQuery($limit: Int) { todos(limit: $limit) { __typename id text } }',
);

/** `startPages((query, after: string | null = null) => query.todoPages({ first: 2, after, prefix }), ...)`. */
export const feedQuery = artifact(
  'Feed_feedPagesQuery',
  'query Feed_feedPagesQuery($first: Int!, $after: String, $prefix: String) { todoPages(first: $first, after: $after, prefix: $prefix) { __typename ' +
    'edges { __typename cursor node { __typename id text } } pageInfo { __typename hasNextPage endCursor } } }',
);

/** `startPages((query, offset = 0) => query.todoList({ offset, limit: 2 }), ...)`. */
export const listQuery = artifact(
  'List_listPagesQuery',
  'query List_listPagesQuery($offset: Int!, $limit: Int!) { todoList(offset: $offset, limit: $limit) { __typename id text } }',
);

export const removeMutation: OperationArtifact = {
  kind: 'mutation',
  name: 'RemoveMutation',
  id: 'remove',
  document: 'mutation RemoveMutation($id: ID!) { removeTodo(id: $id) { __typename id } }',
};

export interface Todo {
  id: string;
  text: string;
}

/**
 * Waits until `check` passes, or fails with its last error: a look every 2 ms, given up only once
 * `timeout` ms have passed and it has looked `timeout / 2` times (`lookUntil`), so a stall of the
 * whole process under load does not use up the wait. A hang still fails, after at least `timeout` ms.
 */
export async function until(check: () => void, timeout = 2000): Promise<void> {
  await untilPasses(check, { timeout, every: 2 });
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
export const steady = (check: () => void, ms = 30, timeout = 2000) =>
  untilSteady(check, { timeout, every: 2, quiet: () => sleep(ms) });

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
export function heldTimers(atLeast: number): {
  pending(): number;
  fire(): void;
  advance(ms: number): void;
  until(check: () => void): Promise<void>;
  restore(): void;
} {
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
  [
    /(\b\w+: )?todoPages\(first: \$first, after: \$after/g,
    (alias) => `${alias ?? 'todoPages: '}todoHistory(last: $first, before: $after`,
  ],
  [
    /(\b\w+: )?todoList\(offset: \$offset, limit: \$limit\)/g,
    (alias) => `${alias ?? 'todoList: '}todoTail(skip: $offset, limit: $limit)`,
  ],
]);
