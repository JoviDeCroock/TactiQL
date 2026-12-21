// The GraphQL endpoint, in the app server's process, standing in for a real one: the visitor by
// their `user` cookie, `@defer` answered in parts (multipart/mixed). Tests can record requests.
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildSchema, experimentalExecuteIncrementally, parse, validate, type ExecutionResult } from 'graphql';

const schema = buildSchema(readFileSync(new URL('../schema.graphql', import.meta.url), 'utf8'));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const users: Record<string, { id: string; name: string }> = { ada: { id: 'u1', name: 'Ada' }, grace: { id: 'u2', name: 'Grace' } };

interface Todo {
  id: string;
  text: string;
  status: 'OPEN' | 'DONE';
}

/** What the endpoint holds, and what it was asked: a test reads and changes it. */
export const state = {
  todos: [] as Todo[],
  requests: [] as { from: 'server' | 'browser'; operation: string; user: string | null; cancelled: boolean }[],
  /** What the comments wait for before they answer: slow, so their `<Later>` part streams after the page. */
  comments: (): Promise<void> => sleep(150),
  /** What the viewer of a user waits for. */
  viewer: (_user: string | undefined): Promise<void> => Promise.resolve(),
};

let recording = false;

export function reset({ recordRequests = false } = {}): void {
  recording = recordRequests;
  state.todos = ['Write the compiler', 'Wire up urql', 'Ship persisted operations', 'Delete the .graphql files', 'Take a nap'].map(
    (text, index) => ({ id: `t${index + 1}`, text, status: index % 2 ? 'DONE' : 'OPEN' }),
  );
  state.requests.length = 0;
  state.comments = () => sleep(150);
  state.viewer = () => Promise.resolve();
}
reset();

const todoOf = (todo: Todo) => ({
  ...todo,
  comments: async ({ first }: { first?: number | null }) => {
    await state.comments();
    return [{ id: `${todo.id}-c1`, body: 'Looks good' }, { id: `${todo.id}-c2`, body: 'Ship it' }].slice(0, first ?? undefined);
  },
});

const rootValue = {
  viewer: async (_args: unknown, context: { user: string | undefined }) => {
    await state.viewer(context.user);
    return (context.user && users[context.user]) ?? null;
  },
  todos: ({ limit }: { limit?: number | null }) => state.todos.slice(0, limit ?? undefined).map(todoOf),
  todoPages: ({ first, after }: { first: number; after?: string | null }) => {
    const start = after ? state.todos.findIndex((todo) => todo.id === after) + 1 : 0;
    const page = state.todos.slice(start, start + first);
    return {
      edges: page.map((todo) => ({ cursor: todo.id, node: todoOf(todo) })),
      pageInfo: { hasNextPage: start + first < state.todos.length, endCursor: page.at(-1)?.id ?? null },
    };
  },
  toggleTodo: ({ id }: { id: string }) => {
    const todo = state.todos.find((each) => each.id === id);
    if (!todo) throw new Error(`No todo ${id}`);
    todo.status = todo.status === 'OPEN' ? 'DONE' : 'OPEN';
    return todoOf(todo);
  },
};

/** The visitor's name in the `user` cookie. */
export const userOf = (cookie: string | undefined): string | undefined => /(?:^|;\s*)user=(\w+)/.exec(cookie ?? '')?.[1];

/** Answers /graphql (a query by GET, as urql sends a short one, or POST): JSON, or multipart/mixed for a query with `@defer`. */
export async function graphql(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body: { query: string; operationName?: string; variables?: Record<string, unknown> };
  if (req.method === 'GET') {
    const params = new URL(req.url ?? '/', 'http://x').searchParams;
    body = { query: params.get('query') ?? '', operationName: params.get('operationName') ?? undefined, variables: JSON.parse(params.get('variables') || '{}') };
  } else {
    let text = '';
    for await (const chunk of req) text += chunk;
    body = JSON.parse(text);
  }
  const user = userOf(req.headers.cookie);
  if (recording) {
    // Only the tests keep a log of visitors and operations.
    const entry: (typeof state.requests)[number] = {
      from: /Mozilla/.test(req.headers['user-agent'] ?? '') ? 'browser' : 'server',
      operation: body.operationName ?? '', user: user ?? null, cancelled: false,
    };
    state.requests.push(entry);
    res.once('close', () => { entry.cancelled = !res.writableFinished; });
  }
  const document = parse(body.query);
  const errors = validate(schema, document);
  if (errors.length) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return void res.end(JSON.stringify({ errors }));
  }
  const result = await experimentalExecuteIncrementally({ schema, document, rootValue, variableValues: body.variables, contextValue: { user } });
  if (!('initialResult' in result)) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return void res.end(JSON.stringify(result as ExecutionResult));
  }
  res.writeHead(200, { 'content-type': 'multipart/mixed; boundary="-"; deferSpec=20220824' });
  const part = (payload: unknown, first = false) => `${first ? '---' : ''}\r\nContent-Type: application/json; charset=utf-8\r\n\r\n${JSON.stringify(payload)}\r\n---`;
  res.write(part(result.initialResult, true));
  for await (const payload of result.subsequentResults) res.write(part(payload));
  res.end('--\r\n');
}
