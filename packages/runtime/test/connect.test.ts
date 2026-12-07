/**
 * `connect(client)` without a component: fetch, watch, ad-hoc queries and subscriptions,
 * against a real GraphQL executor behind urql's document cache.
 */
import { Client, CombinedError, cacheExchange, createRequest, fetchExchange, subscriptionExchange, type ExecutionResult } from '@urql/core';
import { describe, expect, it } from 'vitest';
import { connect, preloaded, type CompiledDefinition, type WatchState } from '../src/client.ts';
import { toDocument, unguarded, type OperationArtifact } from '../src/index.ts';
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
  variables: (arg: unknown) => {
    const $param = (arg ?? {}) as { limit?: number };
    const { limit = 2 } = $param;
    return [{ limit }, $param];
  },
  read: (data, arg) => (data as { todos_1: Todo[] }).todos_1.slice(0, (arg as { limit?: number } | undefined)?.limit ?? 2),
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

  it('hands an ad-hoc query\'s read the values captured by its own call', async () => {
    const server = createServer();
    const api = connect(server.client());
    const artifact = query('script_pageQuery', 'query script_pageQuery($limit: Int) { todos_1: todos(limit: $limit) { __typename id text } }');
    let limit = 1;
    // What the compiler makes of api.query((q) => ({ count: q.todos({ limit }).length, limit })).
    const run = () =>
      api.query(artifact, () => [{ limit }, { limit }], (data: { todos_1: Todo[] }, { limit }: { limit: number }) => ({ count: data.todos_1.length, limit }));
    const first = run();
    limit = 2;
    const second = run();
    expect(await Promise.all([first, second])).toEqual([{ count: 1, limit: 1 }, { count: 2, limit: 2 }]);
  });

  it('preloads with a request whatever the client\'s default policy, and records a preload the cache answered', async () => {
    const server = createServer();
    const client = new Client({ url: 'http://localhost/graphql', exchanges: [cacheExchange, fetchExchange], requestPolicy: 'cache-only', fetch: server.fetch, preferGetMethod: false });
    const api = connect(client);
    await api.preload(todos, 2);
    expect(server.requests).toEqual([{ operation: 'queries_todosQuery', variables: { limit: 2 } }]);
    const key = (limit: number) => createRequest(toDocument(todos.artifact), { limit }).key;
    expect(preloaded(client, key(2))).toBe('ready');
    // Warm: no request, and still a preload a render with a network policy uses.
    const warm = server.client();
    await connect(warm).fetch(todos, 3);
    await connect(warm).preload(todos, 3);
    expect(preloaded(warm, key(3))).toBe('ready');
    // A result with an error is not a preload, partial data or none: the render asks again.
    server.partialFailure = true;
    await api.preload(todos, 4);
    expect(preloaded(client, key(4))).toBe('failed');
    server.partialFailure = false;
    server.fail = 1;
    await api.preload(todos, 5);
    expect(preloaded(client, key(5))).toBeUndefined();
  });

  it('starts no request for a watch its listener stopped or moved on while it was loading', async () => {
    const server = createServer();
    const client = server.client();
    const loaded = (states: WatchState<Todo[]>[]) => until(() => expect(states.some((state) => !state.loading)).toBe(true));
    const states: WatchState<Todo[]>[] = [];
    let onLoading: (() => void) | undefined;
    const stop = connect(client).watch(todos, 1, (state: WatchState<Todo[]>) => {
      states.push(state);
      if (state.loading && onLoading) {
        const act = onLoading;
        onLoading = undefined;
        act();
      }
    });
    await loaded(states);
    onLoading = () => stop.update(3);
    stop.update(2);
    await until(() => expect(states.at(-1)).toMatchObject({ loading: false }));
    expect(texts(states.at(-1)!.data)).toBe('t1 t2 t3');
    onLoading = () => stop();
    stop.update(4);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(server.requests.map((request) => request.variables.limit)).toEqual([1, 3]);
  });

  /** A subscription iterator over a transport the test drives. */
  const stream = () => {
    let sink: { next(result: ExecutionResult): void; complete(): void } | undefined;
    let unsubscribed = 0;
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [subscriptionExchange({ forwardSubscription: () => ({ subscribe: (observer) => ((sink = observer), { unsubscribe: () => void unsubscribed++ }) }) })],
    });
    const artifact: OperationArtifact = { kind: 'subscription', name: 'script_tickSubscription', id: 'tick', document: 'subscription script_tickSubscription { tick }' };
    const iterator = (connect(client).subscription(artifact, 'tick', undefined) as AsyncIterable<number>)[Symbol.asyncIterator]();
    return { iterator, sink: () => sink!, unsubscribed: () => unsubscribed };
  };
  const settled = <T>(promise: Promise<T>) => Promise.race([promise.then((value) => ({ value }), (error: Error) => ({ error: error.message })), new Promise((resolve) => setTimeout(() => resolve('pending'), 30))]);

  it('settles concurrent reads of a subscription in order, and every one left when it is closed', async () => {
    const { iterator, sink } = stream();
    const reads = [iterator.next(), iterator.next(), iterator.next()];
    await new Promise((resolve) => setTimeout(resolve, 5));
    sink().next({ data: { tick: 1 } });
    sink().next({ data: { tick: 2 } });
    expect(await settled(reads[0]!)).toEqual({ value: { done: false, value: 1 } });
    expect(await settled(reads[1]!)).toEqual({ value: { done: false, value: 2 } });
    expect(await settled(reads[2]!)).toBe('pending');
    await iterator.return!();
    expect(await settled(reads[2]!)).toEqual({ value: { done: true, value: undefined } });
  });

  it('ends a subscription\'s pending read when the stream completes', async () => {
    const { iterator, sink, unsubscribed } = stream();
    const read = iterator.next();
    await new Promise((resolve) => setTimeout(resolve, 5));
    sink().complete();
    expect(await settled(read)).toEqual({ value: { done: true, value: undefined } });
    expect(await iterator.next()).toEqual({ done: true, value: undefined });
    expect(unsubscribed()).toBeLessThanOrEqual(1);
  });

  it('ends a completed subscription after its own events: urql\'s completion is not another one', async () => {
    const single = stream();
    await new Promise((resolve) => setTimeout(resolve, 5));
    single.sink().next({ data: { tick: 7 } });
    single.sink().complete();
    expect(await settled(single.iterator.next())).toEqual({ value: { done: false, value: 7 } });
    expect(await settled(single.iterator.next())).toEqual({ value: { done: true, value: undefined } });

    const burst = stream();
    await new Promise((resolve) => setTimeout(resolve, 5));
    for (let tick = 0; tick < 1000; tick++) burst.sink().next({ data: { tick } });
    burst.sink().complete();
    const ticks: number[] = [];
    for await (const tick of { [Symbol.asyncIterator]: () => burst.iterator }) ticks.push(tick);
    expect(ticks).toEqual(Array.from({ length: 1000 }, (_, tick) => tick));
  });

  it('rejects one read with the error that ends a subscription, then is done', async () => {
    for (const pending of [true, false]) {
      const { iterator, sink } = stream();
      const read = pending ? iterator.next() : undefined;
      await new Promise((resolve) => setTimeout(resolve, 5));
      sink().next({ errors: [{ message: 'boom' }] });
      expect(await settled(read ?? iterator.next())).toEqual({ error: '[GraphQL] boom' });
      expect(await settled(iterator.next())).toEqual({ value: { done: true, value: undefined } });
    }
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
