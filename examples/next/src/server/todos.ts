// The todos example's GraphQL server, run by the app's own route handler (`/graphql`):
// the same schema and data. It keeps a log of the operations it answered, for the tests.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSchema, graphql } from 'graphql';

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
    comments: ({ first }: { first?: number }) =>
      [
        { __typename: 'Comment', id: `c${index}a`, body: 'Looks good', author: users[1] },
        { __typename: 'Comment', id: `c${index}b`, body: 'Ship it', author: users[0] },
      ].slice(0, first ?? undefined),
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
}

// Kept on globalThis: Next can load this module once per route bundle.
const state = ((globalThis as { __todos?: { log: Logged[] } }).__todos ??= { log: [] });

/**
 * The manifest of the build that is running: `withNogql` sets `NOGQL_MANIFEST` to the file
 * in the build directory, which `next build` writes and `next dev` keeps up with the code
 * (`persisted-operations.json` is what production builds write for deploying). Read per
 * request, so that `next dev` serves the ids of what it just compiled.
 */
function manifest(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(join(process.cwd(), process.env.NOGQL_MANIFEST!), 'utf8'));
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

/**
 * Answers one GraphQL request: its text, or an id of the manifest the build wrote (production
 * builds send ids only). Queries named `...slow...` take a while, for a streamed Suspense boundary,
 * and so does a request whose variables say "slow" (a todo added as "Slow reply"), for what shows
 * while a mutation runs.
 */
export async function execute(body: Body, authorization: string | null = null): Promise<unknown> {
  const source = body.query ?? (body.documentId ? manifest()[body.documentId] : undefined);
  if (!source) return { errors: [{ message: `No document for the id ${body.documentId}`, extensions: { code: 'PERSISTED_QUERY_NOT_FOUND' } }] };
  const operation = body.operationName ?? /^(?:query|mutation|subscription) (\w+)/.exec(source)?.[1] ?? '';
  const credentials = authorization === `Bearer ${process.env.API_TOKEN ?? 'server-token'}`;
  const entry: Logged = { operation, variables: body.variables ?? {}, persisted: body.query === undefined, credentials };
  if (body.query !== undefined) entry.query = body.query;
  if (body.documentId !== undefined) entry.documentId = body.documentId;
  const member = memberOf(authorization)?.name;
  if (member !== undefined) entry.member = member;
  state.log.push(entry);
  if (/slow/i.test(operation) || /slow/i.test(JSON.stringify(body.variables ?? {}))) await new Promise((resolve) => setTimeout(resolve, 300));
  return graphql({ schema, source, rootValue, variableValues: body.variables, contextValue: { authorization } });
}

export function log(): Logged[] {
  return state.log;
}

export function clearLog(): void {
  state.log.length = 0;
}
