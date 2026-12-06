/**
 * `connect(client)` without a component: fetch, watch, ad-hoc queries and subscriptions,
 * against a real GraphQL executor behind urql's document cache.
 */
import { Client, CombinedError, subscriptionExchange } from '@urql/core';
import { describe, expect, it } from 'vitest';
import { connect, type CompiledDefinition, type WatchState } from '../src/client.ts';
import { unguarded, type OperationArtifact } from '../src/index.ts';
import { createServer, until } from './scenarios.ts';

interface Todo {
  id: string;
  text: string;
}

const query = (name: string, document: string): OperationArtifact => ({ kind: 'query', name, id: name, document, typenames: ['Todo'] });

/** `defineQuery((query, limit: number) => query.todos({ limit }))`, read for `text`. */
const todos: CompiledDefinition = {
  artifact: query('queries_todosQuery', 'query queries_todosQuery($limit: Int) { todos_1: todos(limit: $limit) { __typename id text } }'),
  arity: 1,
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos_1: Todo[] }).todos_1,
};

/** `defineQuery((query, { limit = 2 }: { limit?: number } = {}) => ...)`: a default the variables function applies. */
const defaulted: CompiledDefinition = {
  artifact: todos.artifact,
  arity: 1,
  variables: ($param: { limit?: number } = {}) => {
    const { limit = 2 } = $param;
    return [{ limit }, $param];
  },
  read: (data, { limit = 2 }: { limit?: number } = {}) => (data as { todos_1: Todo[] }).todos_1.slice(0, limit),
};

const texts = (list: unknown) => (list as Todo[]).map((todo) => todo.text).join(' ');

describe('connect(client)', () => {
  it('returns the same object for the same client', () => {
    const server = createServer();
    const client = server.client();
    expect(connect(client)).toBe(connect(client));
    expect(connect(server.client())).not.toBe(connect(client));
  });

  it('fetches a definition with network-only by default, and reads it as the definition does', async () => {
    const server = createServer();
    const api = connect(server.client());
    expect(texts(await api.fetch(todos, 2))).toBe('t1 t2');
    expect(texts(await api.fetch(todos, 2))).toBe('t1 t2');
    expect(server.requests.length).toBe(2);
    expect(texts(await api.fetch(todos, 2, { requestPolicy: 'cache-first' }))).toBe('t1 t2');
    expect(server.requests.length).toBe(2);
    // An argument left out takes the definition's default.
    expect(texts(await api.fetch(defaulted))).toBe('t1 t2');
    expect(server.requests.at(-1)).toEqual({ operation: 'queries_todosQuery', variables: { limit: 2 } });
  });

  it('rejects a fetch on any GraphQL error, with partial data too', async () => {
    const server = createServer();
    const api = connect(server.client());
    server.fail = 1;
    await expect(api.fetch(todos, 3)).rejects.toThrow(CombinedError);
    server.partialFailure = true;
    await expect(api.fetch(todos, 3)).rejects.toThrow(/Text resolver failed/);
  });

  it('runs an ad-hoc query with the variables evaluated at the call', async () => {
    const server = createServer();
    const api = connect(server.client());
    const artifact = query('script_pageQuery', 'query script_pageQuery($limit: Int) { todos_1: todos(limit: $limit) { __typename id text } }');
    let limit = 1;
    const run = () => api.query(artifact, () => [{ limit }, undefined], (data: { todos_1: Todo[] }) => data.todos_1.map((todo) => todo.text));
    expect(await run()).toEqual(['t1']);
    limit = 3;
    expect(await run()).toEqual(['t1', 't2', 't3']);
    // Uncompiled, it says so.
    await expect(api.query(() => 1)).rejects.toThrow(/compiled/);
  });

  it('guards what a fetch returns: a field the compiler did not select throws in development', async () => {
    const server = createServer();
    const api = connect(server.client());
    const [first] = (await api.fetch(todos, 1)) as Record<string, unknown>[];
    expect(() => first!.done).toThrow(/"done" was read/);
    expect(unguarded(first)).toEqual({ __typename: 'Todo', id: 't1', text: 't1' });
  });

  it('watches a definition: loading, then data; the previous data while the argument changes; nothing after stop', async () => {
    const server = createServer();
    const client = server.client();
    const states: WatchState<Todo[]>[] = [];
    const stop = connect(client).watch(todos, 1, (state: WatchState<Todo[]>) => states.push(state));
    expect(states).toEqual([{ data: undefined, loading: true, error: undefined }]);
    await until(() => expect(states.at(-1)?.loading).toBe(false));
    expect(texts(states.at(-1)!.data)).toBe('t1');

    states.length = 0;
    stop.update(2);
    expect(states[0]!.loading).toBe(true);
    expect(texts(states[0]!.data)).toBe('t1');
    await until(() => expect(states.at(-1)?.loading).toBe(false));
    expect(texts(states.at(-1)!.data)).toBe('t1 t2');

    // A refetch of the cached query (another fetch on the same client) reaches the watcher.
    server.revise('!');
    await connect(client).fetch(todos, 2);
    await until(() => expect(texts(states.at(-1)!.data)).toBe('t1! t2!'));

    stop();
    const seen = states.length;
    server.revise('?');
    await connect(client).fetch(todos, 2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(states.length).toBe(seen);
  });

  it('reports an error to the watcher and keeps the data it had', async () => {
    const server = createServer();
    const client = server.client();
    const states: WatchState<Todo[]>[] = [];
    const stop = connect(client).watch(todos, 4, (state: WatchState<Todo[]>) => states.push(state));
    await until(() => expect(states.at(-1)?.loading).toBe(false));
    server.fail = 1;
    stop.update(5);
    await until(() => expect(states.at(-1)?.error).toBeInstanceOf(CombinedError));
    expect(texts(states.at(-1)!.data)).toBe('t1 t2 t3 t4');
    stop();
  });

  it('streams a subscription as an async iterable; breaking out unsubscribes', async () => {
    let unsubscribed = 0;
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [
        subscriptionExchange({
          forwardSubscription: () => ({
            subscribe(sink) {
              let tick = 0;
              const timer = setInterval(() => sink.next({ data: { tick: ++tick } }), 2);
              return {
                unsubscribe() {
                  clearInterval(timer);
                  unsubscribed++;
                },
              };
            },
          }),
        }),
      ],
    });
    const artifact: OperationArtifact = { kind: 'subscription', name: 'script_tickSubscription', id: 'tick', document: 'subscription script_tickSubscription { tick }' };
    const ticks: number[] = [];
    for await (const tick of connect(client).subscription(artifact, 'tick', undefined) as AsyncIterable<number>) {
      ticks.push(tick);
      if (ticks.length === 3) break;
    }
    expect(ticks).toEqual([1, 2, 3]);
    expect(unsubscribed).toBe(1);
  });
});
