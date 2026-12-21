// The todos example's GraphQL server, run by the app's own route handler (`/graphql`):
// the same schema and data. It keeps a log of the operations it answered, for the tests.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSchema, experimentalExecuteIncrementally, parse, validate, type DocumentNode } from 'graphql';

const schema = buildSchema(readFileSync(join(process.cwd(), 'schema.graphql'), 'utf8'));

const users = [
  { __typename: 'User', id: 'u1', name: 'Ada', avatar: ({ size }: { size: number }) => `https://i.pravatar.cc/${size}?u=ada` },
  { __typename: 'User', id: 'u2', name: 'Grace', avatar: ({ size }: { size: number }) => `https://i.pravatar.cc/${size}?u=grace` },
];

const texts = ['Write the compiler', 'Wire up urql', 'Ship persisted operations', 'Delete the .graphql files', 'Take a nap'];

/** The user a caller says they are (`Bearer user:<name>`). */
function memberOf(authorization: string | null) {
  const name = /^Bearer user:(\w+)$/.exec(authorization ?? '')?.[1];
  return name ? { __typename: 'User', id: `user-${name}`, name, avatar: () => '' } : undefined;
}

function createTodo(text: string, index: number, author = users[index % users.length]!) {
  return {
    __typename: 'Todo',
    id: `t${index + 1}`,
    text,
    status: index % 2 ? 'DONE' : 'OPEN',
    author,
    comments: async ({ first }: { first?: number }, context: { authorization: string | null }) => {
      // A test may hold the comments (PATCH /graphql?hold): a part that brings them comes when it releases them.
      await state.held?.promise;
      // Or fail them (PATCH /graphql?fail), or a caller may say they are down (\`Bearer comments-down\`,
      // where no test reaches the state: a build's prerender): the part fails.
      if (state.failing || context.authorization === 'Bearer comments-down') throw new Error('The comments service is down');
      return [
        { __typename: 'Comment', id: `c${index}a`, body: 'Looks good', author: users[1] },
        { __typename: 'Comment', id: `c${index}b`, body: 'Ship it', author: users[0] },
      ].slice(0, first ?? undefined);
    },
  };
}

const todos = texts.map((text, index) => createTodo(text, index));
let created = todos.length;

const rootValue = {
  todos: ({ limit, offset, status }: { limit?: number; offset?: number; status?: string }) =>
    todos.filter((todo) => !status || todo.status === status).slice(offset ?? 0, limit == null ? undefined : (offset ?? 0) + limit),
  todoPages: ({ first, after }: { first: number; after?: string | null }) => {
    const start = after ? todos.findIndex((todo) => todo.id === after) + 1 : 0;
    const page = todos.slice(start, start + first);
    return { edges: page.map((todo) => ({ cursor: todo.id, node: todo })), pageInfo: { hasNextPage: start + first < todos.length, endCursor: page.at(-1)?.id ?? null } };
  },
  search: ({ text }: { text: string }) => [
    ...todos.filter((todo) => todo.text.toLowerCase().includes(text.toLowerCase())),
    ...users.filter((user) => user.name.toLowerCase().includes(text.toLowerCase())),
  ],
  todo: ({ id }: { id: string }) => {
    // A service that fails, for the error boundaries of the end-to-end test.
    if (id === 'boom') throw new Error('The todo service is down');
    return todos.find((todo) => todo.id === id) ?? null;
  },
  // A caller who says who they are (`Bearer user:<name>`) is that user: what one request may never show another.
  // A request without credentials is refused, as a signed-in app's API refuses an anonymous visitor.
  viewer: (_: unknown, context: { authorization: string | null }) => {
    if (!context.authorization) throw new Error('Not signed in');
    return memberOf(context.authorization) ?? users[0];
  },
  addTodo: ({ text }: { text: string }, context: { authorization: string | null }) => {
    const todo = createTodo(text, created++, memberOf(context.authorization) ?? users[0]);
    todo.status = 'OPEN';
    todos.unshift(todo);
    return todo;
  },
  toggleTodo: ({ id }: { id: string }) => {
    const todo = todos.find((candidate) => candidate.id === id);
    if (!todo) throw new Error(`No todo with id ${id}`);
    todo.status = todo.status === 'DONE' ? 'OPEN' : 'DONE';
    return todo;
  },
  deleteTodo: ({ id }: { id: string }) => {
    const index = todos.findIndex((todo) => todo.id === id);
    if (index >= 0) todos.splice(index, 1);
    return index >= 0;
  },
};

/** An operation the server answered: its name, variables, whether it came as an id of the persisted manifest, and what was sent. */
export interface Logged {
  operation: string;
  variables: Record<string, unknown>;
  persisted: boolean;
  /** The document text, when the request had one. */
  query?: string;
  documentId?: string;
  /** Whether it carried the server's credentials: a server component's api sent it, not the browser or the server's HTML pass. */
  credentials: boolean;
  /** The member it was sent as (`Bearer user:<name>`, or the route's `member` cookie), if any. */
  member?: string;
  /** When the server took it (`Date.now()`): what a test's failure says of the order of requests. */
  at: number;
  /** For an answer in parts (`@defer`): how many payloads it has sent so far, the first one included. */
  payloads?: number;
}

interface Held {
  promise: Promise<void>;
  release(): void;
}

// Kept on globalThis: Next can load this module once per route bundle.
const state = ((globalThis as { __todos?: { log: Logged[]; held?: Held | undefined; failing?: boolean; open?: number } }).__todos ??= { log: [] });

/** The todos' comments wait until `release()` (the tests' way to order a response's parts). */
export function hold(): void {
  if (state.held) return;
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  state.held = { promise, release };
}

/** The todos' comments fail until `release()`. */
export function fail(): void {
  state.failing = true;
}

export function release(): void {
  state.held?.release();
  state.held = undefined;
  state.failing = false;
}

/**
 * For the tests (`GET /graphql?state`): whether the comments are held or failing, the todos as
 * they stand, and how many answers in parts are still open (neither ended nor cancelled by the caller).
 */
export function inspect(): { held: boolean; failing: boolean; todos: string[]; open: number } {
  return { held: !!state.held, failing: !!state.failing, todos: todos.map((todo) => `${todo.id} ${todo.status} ${todo.text}`), open: state.open ?? 0 };
}

/** An answer in parts started (`opened`), and ended or was cancelled by its caller (`closed`). */
export function opened(): void {
  state.open = (state.open ?? 0) + 1;
}

export function closed(): void {
  state.open = (state.open ?? 0) - 1;
}

/**
 * The manifest of the build that is running: `withTactiql` sets `TACTIQL_MANIFEST` to the file
 * in the build directory, which `next build` writes and `next dev` keeps up with the code
 * (`persisted-operations.json` is what production builds write for deploying). Read per
 * request, so that `next dev` serves the ids of what it just compiled.
 */
function manifest(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(join(process.cwd(), process.env.TACTIQL_MANIFEST!), 'utf8'));
  } catch {
    return {};
  }
}

interface Body {
  query?: string;
  documentId?: string;
  operationName?: string;
  variables?: Record<string, unknown>;
}

/** A response in parts (`@defer`): the first payload, then the others as they come. */
export interface Incremental {
  initialResult: unknown;
  subsequentResults: AsyncIterable<unknown>;
}

/** An answer in one piece. */
export interface Whole {
  data?: unknown;
  errors?: readonly unknown[];
}

/**
 * The HTTP response for an answer: JSON, or one in parts as servers that answer `@defer` send
 * it (multipart/mixed, each payload followed by its boundary).
 */
export function respond(result: Whole | Incremental): Response {
  // Each answer closes its connection. The app's server components ask this server, which runs
  // in the same next dev, over kept-alive sockets; one left idle while a route compiles can be
  // closed by the server (Node's 5 s) as the next request reuses it: read ECONNRESET, a 500 for
  // the page. Without reuse there is no such race.
  const headers = { connection: 'close' };
  if (!('initialResult' in result)) return Response.json(result, { headers });
  const encoder = new TextEncoder();
  const part = (payload: unknown, first: boolean) =>
    encoder.encode(`${first ? '---' : ''}\r\nContent-Type: application/json; charset=utf-8\r\n\r\n${JSON.stringify(payload)}\r\n---`);
  // Counted while open, for the tests (GET /graphql?state): a caller that went away cancels it.
  opened();
  let done = false;
  const finish = () => {
    if (!done) closed();
    done = true;
  };
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        controller.enqueue(part(result.initialResult, true));
        for await (const payload of result.subsequentResults) {
          if (done) return;
          controller.enqueue(part(payload, false));
        }
        if (done) return;
        controller.enqueue(encoder.encode('--\r\n'));
        controller.close();
      } finally {
        finish();
      }
    },
    cancel: finish,
  });
  return new Response(stream, { headers: { ...headers, 'Content-Type': 'multipart/mixed; boundary="-"; deferSpec=20220824' } });
}

/**
 * Answers one GraphQL request: its text, or an id of the manifest the build wrote (production
 * builds send ids only). Queries named `...slow...` take a while, for a streamed Suspense boundary,
 * and so does a request whose variables say "slow" (a todo added as "Slow reply"), for what shows
 * while a mutation runs.
 * A document with `@defer` is answered in parts (`Incremental`), the rest in one piece.
 */
export async function execute(body: Body, authorization: string | null = null): Promise<Whole | Incremental> {
  const source = body.query ?? (body.documentId ? manifest()[body.documentId] : undefined);
  if (!source) return { errors: [{ message: `No document for the id ${body.documentId}`, extensions: { code: 'PERSISTED_QUERY_NOT_FOUND' } }] };
  const operation = body.operationName ?? /^(?:query|mutation|subscription) (\w+)/.exec(source)?.[1] ?? '';
  const credentials = authorization === `Bearer ${process.env.API_TOKEN ?? 'server-token'}`;
  const entry: Logged = { operation, variables: body.variables ?? {}, persisted: body.query === undefined, credentials, at: Date.now() };
  if (body.query !== undefined) entry.query = body.query;
  if (body.documentId !== undefined) entry.documentId = body.documentId;
  const member = memberOf(authorization)?.name;
  if (member !== undefined) entry.member = member;
  if (process.env.TACTIQL_E2E === '1') state.log.push(entry);
  if (/slow/i.test(operation) || /slow/i.test(JSON.stringify(body.variables ?? {}))) await new Promise((resolve) => setTimeout(resolve, 300));
  let document: DocumentNode;
  try {
    document = parse(source);
  } catch (error) {
    return { errors: [error] };
  }
  const errors = validate(schema, document);
  if (errors.length) return { errors };
  const result = (await experimentalExecuteIncrementally({ schema, document, rootValue, variableValues: body.variables, contextValue: { authorization } })) as Whole | Incremental;
  if (!('initialResult' in result)) return result;
  entry.payloads = 1;
  return {
    initialResult: result.initialResult,
    subsequentResults: (async function* () {
      for await (const payload of result.subsequentResults) {
        entry.payloads!++;
        yield payload;
      }
    })(),
  };
}

export function log(): Logged[] {
  return state.log;
}

export function clearLog(): void {
  state.log.length = 0;
}
