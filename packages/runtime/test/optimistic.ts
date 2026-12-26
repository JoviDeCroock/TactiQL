/**
 * The server and artifacts of the optimistic-update scenarios (`optimistic/`): a real GraphQL
 * executor behind urql's document cache and Graphcache. The server answers from its state when a
 * request arrives and sends the answer after a delay the test picks, so a slow fetch carries data
 * from before a mutation that overtakes it. Other tests use the server and the helpers here too.
 */
import { Client, cacheExchange, fetchExchange, type Exchange, type RequestPolicy } from '@urql/core';
import { buildSchema, execute, parse } from 'graphql';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import type { OperationArtifact } from '../src/index.ts';
// Loading src/testing.ts installs every feature, as this module did before its scenarios moved out: test files that import only it rely on that.
import '../src/testing.ts';

export { gate } from './scenarios.ts';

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

export interface Request {
  operation: string;
  variables: Record<string, unknown>;
  /** Mutations that had answered when this request arrived. */
  after: number;
}

export interface Todo {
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

export interface Connection {
  edges: { cursor: string; node: Todo }[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

export function createServer() {
  const server = {
    todos: Array.from({ length: 5 }, (_, index): Todo => ({
      id: `t${index + 1}`,
      text: `todo ${index + 1}`,
      done: false,
    })),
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
      return new Client({
        url: 'http://localhost/graphql',
        exchanges: [exchange, ...more, fetchExchange],
        requestPolicy: server.requestPolicy,
        fetch,
        preferGetMethod: false,
      });
    },
  };
  const find = (id: string) => server.todos.find((todo) => todo.id === id) ?? null;
  // `note(locale)`: a field with arguments, derived from the todo.
  const note = (todo: Todo) => ({
    ...todo,
    links: todo.links ?? [],
    note: ({ locale }: { locale: string }) => `${locale}:${todo.done}`,
  });
  const rootValue = {
    todos: ({ limit }: { limit?: number | null }) => server.todos.slice(0, limit ?? undefined).map(note),
    todo: ({ id }: { id: string }) => find(id),
    mentions: ({ first }: { first?: number | null }) => server.mentions.slice(0, first ?? undefined),
    // A list whose items may be null: a null after the first todo.
    maybeTodos: ({ limit }: { limit?: number | null }) =>
      server.todos
        .slice(0, limit ?? undefined)
        .flatMap((todo, index) => (index === 0 ? [note(todo), null] : [note(todo)])),
    todoPages: ({ first, after }: { first: number; after?: string | null }) => {
      const start = after ? server.todos.findIndex((todo) => todo.id === after) + 1 : 0;
      const slice = server.todos.slice(start, start + first);
      return {
        edges: slice.map((node) => ({ cursor: node.id, node })),
        pageInfo: {
          hasNextPage: start + first < server.todos.length,
          endCursor: slice.at(-1)?.id ?? null,
          hasPreviousPage: start > 0,
          startCursor: slice[0]?.id ?? null,
        },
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
        pageInfo: {
          hasNextPage: false,
          endCursor: slice.at(-1)?.id ?? null,
          hasPreviousPage: start > 0,
          startCursor: slice[0]?.id ?? null,
        },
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
    comment: ({ body, author }: { todo: string; body: string; author: string }) => ({
      id: `c${++server.serial}`,
      body,
      author: { id: author, name: `user ${author}` },
    }),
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
    const body = JSON.parse(String(init?.body)) as {
      query: string;
      operationName: string;
      variables?: Record<string, unknown>;
    };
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
        : JSON.parse(
            JSON.stringify(
              await execute({ schema, document: parse(body.query), rootValue, variableValues: request.variables }),
            ),
          );
    await new Promise((resolve) => setTimeout(resolve, server.delay(request, number)));
    await hold;
    if (mutation) server.answered++;
    return Response.json(result);
  };
  return server;
}

export const query = (name: string, document: string): OperationArtifact => ({
  kind: 'query',
  name,
  id: name,
  document,
  typenames: ['Todo'],
});

/**
 * `startQuery().todos({ limit })`, reading `id` and `done`. Each test passes its own
 * limit: @urql/preact keeps suspended queries by request key across clients.
 */
export const todosQuery = query(
  'TodosQuery',
  'query TodosQuery($limit: Int) { todos(limit: $limit) { __typename id done } }',
);
/** `startQuery().todo({ id })`. */
export const todoQuery = query('TodoQuery', 'query TodoQuery($id: ID!) { todo(id: $id) { __typename id done } }');
export const feedQuery = query(
  'Feed_feedPagesQuery',
  'query Feed_feedPagesQuery($first: Int!, $after: String) { todoPages(first: $first, after: $after) { __typename ' +
    'edges { __typename cursor node { __typename id done } } pageInfo { __typename hasNextPage endCursor } } }',
);

export const mutation = (name: string, document: string, optimistic = true): OperationArtifact => ({
  kind: 'mutation',
  name,
  id: name,
  document,
  typenames: ['Todo'],
  ...(optimistic ? { optimistic: { keys: { Todo: ['id'] } } } : {}),
});

/** What the compiler makes of `mutation.toggleTodo({ id }, { optimistic: { id, done } })`. */
export const toggleMutation = mutation(
  'ToggleMutation',
  'mutation ToggleMutation($id: ID!) { toggleTodo(id: $id) { __typename id done } }',
);
export const setDoneMutation = mutation(
  'SetDoneMutation',
  'mutation SetDoneMutation($id: ID!, $done: Boolean!) { setDone(id: $id, done: $done) { __typename id done } }',
);

export type Mutate = (
  artifact: OperationArtifact,
  field: string,
  variables: object,
  options?: object,
) => Promise<unknown>;

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const show = (todos: readonly { id: string; done: boolean }[]) =>
  todos.map((todo) => `${todo.id}:${todo.done ? 'x' : 'o'}`).join(' ');

/**
 * Catches code that queues microtasks without end, which freezes the event loop (and
 * vitest with it, so a test could never time out): past 10,000 microtasks queued
 * through the global with no timer firing in between, it stops queuing them, which
 * ends the loop, and the test fails.
 */
function watchdog() {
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

/** Every test of the file runs under the watchdog; after each the view unmounts and the spies are taken back. */
export function guardEventLoop(view: { unmount(): void }): void {
  let dog: ReturnType<typeof watchdog> | undefined;
  beforeEach(() => {
    dog = watchdog();
  });
  afterEach(() => {
    view.unmount();
    dog?.restore();
    vi.restoreAllMocks();
    expect(dog?.tripped, 'the event loop was starved by microtasks queued without end').toBe(false);
  });
}
