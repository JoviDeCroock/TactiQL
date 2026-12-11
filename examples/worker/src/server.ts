// A GraphQL server in the same process, standing in for a real endpoint: a urql client
// whose fetch and subscriptions run graphql-js against the schema.
import { readFileSync } from 'node:fs';
import { Client, cacheExchange, fetchExchange, subscriptionExchange } from '@urql/core';
import { buildSchema, graphql, parse, subscribe, type ExecutionResult } from 'graphql';

const schema = buildSchema(readFileSync(new URL('../schema.graphql', import.meta.url), 'utf8'));

const users = [
  { id: 'u1', name: 'Ada', avatar: () => '' },
  { id: 'u2', name: 'Grace', avatar: () => '' },
];
const todos = ['Write the compiler', 'Wire up urql', 'Ship persisted operations', 'Delete the .graphql files', 'Take a nap'].map(
  (text, index) => ({ id: `t${index + 1}`, text, status: index % 2 ? 'DONE' : 'OPEN', author: users[index % 2]!, comments: () => [] }),
);
type Todo = (typeof todos)[number];

const listeners = new Set<(todo: Todo) => void>();

/** One `todoAdded` subscription's events, as graphql-js expects them. */
async function* todoAdded(): AsyncGenerator<{ todoAdded: Todo }> {
  const queued: Todo[] = [];
  let wake: (() => void) | undefined;
  const listener = (todo: Todo) => {
    queued.push(todo);
    wake?.();
  };
  listeners.add(listener);
  try {
    for (;;) {
      while (queued.length) yield { todoAdded: queued.shift()! };
      await new Promise<void>((resolve) => (wake = resolve));
    }
  } finally {
    listeners.delete(listener);
  }
}

const rootValue = {
  todos: ({ limit, offset, status }: { limit?: number; offset?: number; status?: string }) =>
    todos.filter((todo) => !status || todo.status === status).slice(offset ?? 0, limit == null ? undefined : (offset ?? 0) + limit),
  viewer: () => users[0],
  addTodo: ({ text }: { text: string }) => {
    const todo = { id: `t${todos.length + 1}`, text, status: 'OPEN', author: users[0]!, comments: () => [] };
    todos.push(todo);
    for (const listener of listeners) listener(todo);
    return todo;
  },
  todoAdded,
};

/** Requests the server answered, by operation name. */
export const requests: string[] = [];

/** Subscriptions running now. */
export const listening = () => listeners.size;

export function createClient(): Client {
  return new Client({
    url: 'http://localhost/graphql',
    preferGetMethod: false,
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { query: string; operationName: string; variables?: Record<string, unknown> };
      requests.push(body.operationName);
      const result = await graphql({ schema, source: body.query, rootValue, variableValues: body.variables });
      return Response.json(result);
    },
    exchanges: [
      cacheExchange,
      fetchExchange,
      subscriptionExchange({
        forwardSubscription: (request) => ({
          subscribe(sink) {
            let stream: AsyncIterator<ExecutionResult> | undefined;
            let closed = false;
            void (async () => {
              const result = await subscribe({ schema, document: parse(request.query!), rootValue, variableValues: request.variables });
              if (!(Symbol.asyncIterator in result)) return sink.next(result);
              stream = result;
              if (closed) return void stream.return?.();
              for await (const event of result) sink.next(event);
              sink.complete();
            })().catch((error) => sink.error(error)); // a throw ends the request with it, not never
            return {
              unsubscribe() {
                closed = true;
                void stream?.return?.();
              },
            };
          },
        }),
      }),
    ],
  });
}
