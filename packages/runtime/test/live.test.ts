/**
 * `api.live()`: a definition's result as signals, with no component, against a real
 * GraphQL executor behind urql's document cache.
 */
import { batch, computed, effect, signal } from '@preact/signals-core';
import { cacheExchange, Client, fetchExchange, mapExchange, subscriptionExchange, type Exchange, type ExecutionResult } from '@urql/core';
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
import { describe, expect, it } from 'vitest';
import { connect as connectCore, type CompiledDefinition } from '../src/client.ts';
import { toDocument, unguarded, type OperationArtifact } from '../src/index.ts';
import { connect, errorsOf, isStale, refetch } from '../src/signals.ts';
import { mock, mockLive, restoreLive } from '../src/testing.ts';
import { overlayCount } from '../src/optimistic.ts';
import { createServer as createOptimisticServer, gate, query as optimisticQuery, show as showTodos } from './optimistic.ts';
import { createServer, quiet, until } from './scenarios.ts';

interface Todo {
  id: string;
  text: string | null;
}

const artifact: OperationArtifact = {
  kind: 'query',
  name: 'queries_todosQuery',
  id: 'queries_todosQuery',
  document: 'query queries_todosQuery($limit: Int) { todos_1: todos(limit: $limit) { __typename id text } }',
  typenames: ['Todo'],
};

/** `defineQuery((query, limit: number) => query.todos({ limit }))`, read for `text`. */
const todos: CompiledDefinition = {
  artifact,
  arity: 1,
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos_1: Todo[] }).todos_1,
};

/** `defineQuery((query, limit: number | null) => (limit ? query.todos({ limit }) : null))`: nothing is sent without a limit. */
const maybe: CompiledDefinition = {
  artifact: {
    ...artifact,
    name: 'queries_maybeQuery',
    id: 'queries_maybeQuery',
    document: 'query queries_maybeQuery($limit: Int, $on: Boolean!) { todos_1: todos(limit: $limit) @include(if: $on) { __typename id text } }',
    skip: { root: 'Query', unless: [['on']] },
    guards: ['on'],
  },
  arity: 1,
  variables: (limit) => [{ limit, on: !!limit }, limit],
  read: (data, limit) => (limit ? (data as { todos_1: Todo[] }).todos_1 : null),
};

const texts = (list: unknown) => (list as Todo[] | undefined)?.map((todo) => todo.text).join(' ');
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A client whose query operations that may reach the network are counted (reading the cache is not one). */
function counted(server: ReturnType<typeof createServer>) {
  const operations: number[] = [];
  const client = server.client(true, [
    mapExchange({
      onOperation: (operation) => void (operation.kind === 'query' && operation.context.requestPolicy !== 'cache-only' && operations.push(operation.key)),
    }),
  ]);
  return { client, operations };
}

describe('api.live()', () => {
  it('is the core api of the client, with live', () => {
    const client = createServer().client();
    expect(connect(client)).toBe(connectCore(client));
    expect(typeof connect(client).live).toBe('function');
  });

  it('sends nothing until a signal has a subscriber; peek and unwatched computeds start nothing', async () => {
    const server = createServer();
    const todo = connect(server.client()).live(todos, 2);
    const count = computed(() => (todo.data.value as Todo[] | undefined)?.length ?? 0);
    expect(todo.data.peek()).toBeUndefined();
    expect(todo.loading.value).toBe(true);
    expect(count.value).toBe(0);
    await sleep(20);
    expect(server.requests).toEqual([]);
  });

  it('loads once for many subscribers, and stops a microtask after the last leaves', async () => {
    const server = createServer();
    const todo = connect(server.client()).live(todos, 2);
    const seen: (string | undefined)[] = [];
    const stops = [effect(() => void seen.push(texts(todo.data.value))), effect(() => void todo.loading.value), effect(() => void todo.error.value)];
    await until(() => expect(texts(todo.data.peek())).toBe('t1 t2'));
    expect(todo.loading.peek()).toBe(false);
    expect(server.requests.length).toBe(1);
    expect(seen).toEqual([undefined, 't1 t2']);
    for (const stop of stops) stop();
    // Readable after the last subscriber left.
    expect(texts(todo.data.value)).toBe('t1 t2');
  });

  it('does not request again for a subscriber that leaves and comes back in the same turn (StrictMode)', async () => {
    const server = createServer();
    const { client, operations } = counted(server);
    const todo = connect(client).live(todos, 3);
    let stop = effect(() => void todo.data.value);
    stop();
    stop = effect(() => void todo.data.value);
    await until(() => expect(texts(todo.data.peek())).toBe('t1 t2 t3'));
    expect(operations.length).toBe(1);
    expect(server.requests.length).toBe(1);
    stop();
    await tick();
    // After the teardown, observation resumes by reading the cache: no request.
    stop = effect(() => void todo.data.value);
    await sleep(20);
    expect(server.requests.length).toBe(1);
    stop();
  });

  it('shows what the cache has to the first value a subscriber sees, synchronously and not loading', async () => {
    const server = createServer();
    const client = server.client();
    const api = connect(client);
    await api.fetch(todos, 2, { requestPolicy: 'cache-first' });
    const todo = api.live(todos, 2);
    const seen: [string | undefined, boolean][] = [];
    const stop = effect(() => void seen.push([texts(todo.data.value), todo.loading.value]));
    expect(seen).toEqual([['t1 t2', false]]);
    await sleep(20);
    expect(seen).toEqual([['t1 t2', false]]);
    expect(server.requests.length).toBe(1);
    stop();
  });

  it('uses a preload, finished or in flight, and asks again after a failed one', async () => {
    const server = createServer();
    const api = connect(server.client());
    // Finished, under network-only: the subscriber reads it.
    await api.preload(todos, 2);
    const done = api.live(todos, 2, { requestPolicy: 'network-only' });
    let stop = effect(() => void done.data.value);
    expect(texts(done.data.peek())).toBe('t1 t2');
    await sleep(20);
    expect(server.requests.length).toBe(1);
    stop();
    // In flight: the subscriber shares the request.
    const flying = api.live(todos, 3);
    void api.preload(todos, 3);
    stop = effect(() => void flying.data.value);
    await until(() => expect(texts(flying.data.peek())).toBe('t1 t2 t3'));
    await sleep(20);
    expect(server.requests.length).toBe(2);
    stop();
    // Failed: asked again.
    server.fail = 1;
    await api.preload(todos, 4);
    const failed = api.live(todos, 4);
    stop = effect(() => void failed.data.value);
    await until(() => expect(texts(failed.data.peek())).toBe('t1 t2 t3 t4'));
    expect(server.requests.length).toBe(4);
    stop();
  });

  it('updates what nobody watches when a preload settles, so an unwatched computed reads it', async () => {
    const server = createServer();
    const api = connect(server.client());
    const todo = api.live(todos, 2);
    const count = computed(() => (todo.data.value as Todo[] | undefined)?.length ?? 0);
    expect(count.value).toBe(0);
    await api.preload(todos, 2);
    expect(count.value).toBe(2);
    expect(todo.loading.value).toBe(false);
  });

  it('follows a signal argument: clears the data, or keeps it marked stale with keepPrevious', async () => {
    const server = createServer();
    const api = connect(server.client());
    const limit = signal(1);
    const cleared = api.live(todos, limit);
    const kept = api.live(todos, limit, { keepPrevious: true });
    const seen: string[] = [];
    const stops = [
      effect(() => void seen.push(`clear:${texts(cleared.data.value)}:${cleared.loading.value}`)),
      effect(() => void seen.push(`keep:${texts(kept.data.value)}:${kept.loading.value}:${isStale(kept)}`)),
    ];
    await until(() => expect(texts(kept.data.peek())).toBe('t1'));
    await until(() => expect(texts(cleared.data.peek())).toBe('t1'));
    seen.length = 0;
    limit.value = 2;
    expect(cleared.data.peek()).toBeUndefined();
    expect(cleared.loading.peek()).toBe(true);
    expect(texts(kept.data.peek())).toBe('t1');
    expect(isStale(kept.data.peek())).toBe(true);
    expect(isStale(kept)).toBe(true);
    await until(() => expect(texts(kept.data.peek())).toBe('t1 t2'));
    await until(() => expect(texts(cleared.data.peek())).toBe('t1 t2'));
    expect(isStale(kept.data.peek())).toBe(false);
    expect(seen).toContain('clear:undefined:true');
    expect(seen).not.toContain('clear:t1:true');
    for (const stop of stops) stop();
  });

  it('drops the late answer of an earlier argument: the latest argument wins', async () => {
    const server = createServer();
    server.delay = (_number, variables) => (variables.limit === 1 ? 60 : 5);
    const api = connect(server.client());
    const limit = signal(1);
    const todo = api.live(todos, limit);
    const seen: (string | undefined)[] = [];
    const stop = effect(() => void seen.push(texts(todo.data.value)));
    await tick();
    limit.value = 2;
    await until(() => expect(texts(todo.data.peek())).toBe('t1 t2'));
    await sleep(80);
    expect(texts(todo.data.peek())).toBe('t1 t2');
    expect(seen).not.toContain('t1');
    stop();
  });

  it('is strict on a first load: an error and no data, unless partial', async () => {
    const server = createServer();
    server.partialFailure = true;
    const api = connect(server.client());
    const strict = api.live(todos, 3);
    const partial = api.live(todos, 3, { partial: true });
    const stops = [effect(() => void strict.data.value), effect(() => void partial.data.value)];
    await until(() => expect(strict.error.peek()).toBeDefined());
    expect(strict.data.peek()).toBeUndefined();
    expect(strict.error.peek()!.message).toContain('queries_todosQuery failed at todos.0.text');
    await until(() => expect(partial.data.peek()).toBeDefined());
    expect(texts(partial.data.peek())).toBe(' t2 ');
    expect(errorsOf(partial.data.peek()).map((error) => error.path)).toEqual([['todos', 0, 'text'], ['todos', 2, 'text']]);
    expect(errorsOf(partial)).toHaveLength(2);
    for (const stop of stops) stop();
  });

  it('keeps the data when a refresh fails; refetch asks the network and rejects', async () => {
    const server = createServer();
    const api = connect(server.client());
    const todo = api.live(todos, 2);
    const stop = effect(() => void todo.data.value);
    await until(() => expect(texts(todo.data.peek())).toBe('t1 t2'));
    server.revise('!');
    await refetch(todo);
    await until(() => expect(texts(todo.data.peek())).toBe('t1! t2!'));
    server.fail = 1;
    await expect(refetch(todo.data.peek())).rejects.toThrow('queries_todosQuery failed');
    await until(() => expect(todo.error.peek()).toBeDefined());
    expect(texts(todo.data.peek())).toBe('t1! t2!');
    expect(server.requests.length).toBe(3);
    stop();
  });

  it('sends nothing for an argument that excludes every root field: not loading, the callback\'s value', async () => {
    const server = createServer();
    const api = connect(server.client());
    const limit = signal<number | null>(null);
    const todo = api.live(maybe, limit);
    expect(todo.loading.value).toBe(false);
    expect(todo.data.value).toBeNull();
    const stop = effect(() => void todo.data.value);
    await sleep(20);
    expect(server.requests).toEqual([]);
    limit.value = 2;
    await until(() => expect(texts(todo.data.peek())).toBe('t1 t2'));
    stop();
  });

  it('two arguments that both send nothing: the callback reads each, and subscribers are told (watched and unwatched)', async () => {
    /** `defineQuery((query, label: string) => (label === 'all' ? query.todos() : `No todos for ${label}`))`. */
    const labelled: CompiledDefinition = {
      ...maybe,
      variables: (label) => [{ limit: null, on: label === 'all' }, label],
      read: (data, label) => (label === 'all' ? (data as { todos_1: Todo[] }).todos_1 : `No todos for ${label as string}`),
    };
    const server = createServer();
    const api = connect(server.client());
    const label = signal('first');
    const todo = api.live(labelled, label);
    const unwatched = computed(() => todo.data.value);
    expect(unwatched.value).toBe('No todos for first');
    label.value = 'second';
    expect(unwatched.value).toBe('No todos for second');
    const seen: unknown[] = [];
    const stop = effect(() => void seen.push(todo.data.value));
    label.value = 'third';
    expect(todo.data.peek()).toBe('No todos for third');
    expect(todo.loading.peek()).toBe(false);
    // The same argument again: the same value, nothing told.
    label.value = 'third';
    expect(seen).toEqual(['No todos for second', 'No todos for third']);
    label.value = 'all';
    await until(() => expect((todo.data.peek() as Todo[] | undefined)?.length).toBeGreaterThan(0));
    label.value = 'fourth';
    expect(todo.data.peek()).toBe('No todos for fourth');
    expect(server.requests).toHaveLength(1);
    stop();
  });

  it('stops for good when disposed', async () => {
    const server = createServer();
    const limit = signal(1);
    const todo = connect(server.client()).live(todos, limit);
    const stop = effect(() => void todo.data.value);
    await until(() => expect(texts(todo.data.peek())).toBe('t1'));
    todo.dispose();
    limit.value = 2;
    await sleep(20);
    expect(texts(todo.data.peek())).toBe('t1');
    expect(server.requests.length).toBe(1);
    stop();
  });

  it('keeps two clients apart: the same argument, different data', async () => {
    const one = createServer();
    const other = createServer();
    other.revise('?');
    const a = connect(one.client()).live(todos, 2);
    const b = connect(other.client()).live(todos, 2);
    const stops = [effect(() => void a.data.value), effect(() => void b.data.value)];
    await until(() => expect(texts(a.data.peek())).toBe('t1 t2'));
    await until(() => expect(texts(b.data.peek())).toBe('t1? t2?'));
    expect(texts(a.data.peek())).toBe('t1 t2');
    for (const stop of stops) stop();
  });

  it('runs the three-step race: preload A, subscribe, switch to B, A arrives late, B returns partial data with an error', async () => {
    const server = createServer();
    server.partialFailure = true;
    server.delay = (_number, variables) => (variables.limit === 1 ? 80 : 10);
    const api = connect(server.client());
    const limit = signal(1);
    const todo = api.live(todos, limit, { partial: true });
    const states: string[] = [];
    void api.preload(todos, 1);
    const stop = effect(() => void states.push(`${texts(todo.data.value)}|${todo.loading.value}|${todo.error.value ? 'error' : ''}`));
    expect(states).toEqual(['undefined|true|']);
    limit.value = 3;
    await until(() => expect(todo.data.peek()).toBeDefined());
    await until(() => expect(states).toEqual(['undefined|true|', ' t2 |false|error']));
    await quiet();
    expect(states).toEqual(['undefined|true|', ' t2 |false|error']);
    expect(errorsOf(todo)).toHaveLength(2);
    // The preload of A and B: two requests, and none for A from the subscriber.
    expect(server.requests.map((request) => request.variables.limit)).toEqual([1, 3]);
    stop();
  });

  it('guards the data: a field the definition did not select throws in development', async () => {
    const server = createServer();
    const todo = connect(server.client()).live(todos, 1);
    const stop = effect(() => void todo.data.value);
    await until(() => expect(todo.data.peek()).toBeDefined());
    const [first] = todo.data.peek() as Todo[];
    expect(() => (first as unknown as { done: boolean }).done).toThrow(/done/);
    expect(unguarded(first)).toEqual({ __typename: 'Todo', id: 't1', text: 't1' });
    stop();
  });
});

/**
 * A live query has no render to compute its variables in: every signal its compiled
 * `variables()` reads is followed, not only the argument (a reader's field argument
 * `comments({ first: size.value })`, a reader's condition `details.value && todo.text`).
 */
describe('api.live(): variables that read signals', () => {
  /** `todos(limit)` read for `text` under `details` (a reader's `details.value && todo.text`), and `more` with `size.value` (a reader's field argument). */
  const details = signal(false);
  const size = signal(1);
  const guarded: CompiledDefinition = {
    artifact: {
      kind: 'query',
      name: 'queries_guardedQuery',
      id: 'queries_guardedQuery',
      document:
        'query queries_guardedQuery($limit: Int, $details: Boolean!, $size: Int) { todos_1: todos(limit: $limit) { __typename id text @include(if: $details) } more: todos(limit: $size) { __typename id } }',
      typenames: ['Todo'],
      guards: ['details'],
      verify: { conditions: { text: ['details'] } },
    },
    arity: 1,
    variables: (limit) => [{ limit, details: !!details.value, size: size.value }, limit],
    read: (data) => data as { todos_1: Todo[]; more: { id: string }[] },
  };
  type Guarded = { todos_1: Todo[]; more: { id: string }[] };

  it('runs the definition again when a signal of a variable changes, once per batch, keeping the data on screen marked stale', async () => {
    details.value = false;
    size.value = 1;
    const server = createServer();
    const api = connect(server.client());
    const live = api.live(guarded, 2);
    const seen: string[] = [];
    const stop = effect(() => {
      const data = live.data.value as Guarded | undefined;
      seen.push(`${data?.more.length}:${live.loading.value}:${isStale(live)}`);
    });
    await until(() => expect(live.loading.peek()).toBe(false));
    batch(() => {
      size.value = 3;
      size.value = 2;
      details.value = true;
    });
    // The same object, stale and loading, until the answer for the new variables is in.
    expect((live.data.peek() as Guarded).more.length).toBe(1);
    expect(isStale(live.data.peek())).toBe(true);
    expect(live.loading.peek()).toBe(true);
    await until(() => expect(live.loading.peek()).toBe(false));
    expect((live.data.peek() as Guarded).more.length).toBe(2);
    expect(isStale(live)).toBe(false);
    expect(server.requests.map((request) => request.variables)).toEqual([
      { limit: 2, details: false, size: 1 },
      { limit: 2, details: true, size: 2 },
    ]);
    expect(seen).toEqual(['undefined:true:false', '1:false:false', '1:true:true', '2:false:false']);
    stop();
  });

  it('while stale, a field only the new variables include reads undefined and the old argument value is read as it was, without the guard throwing', async () => {
    details.value = false;
    size.value = 1;
    const server = createServer();
    server.delay = (number) => (number === 2 ? 40 : 5);
    const live = connect(server.client()).live(guarded, 2);
    const stop = effect(() => void live.data.value);
    await until(() => expect(live.loading.peek()).toBe(false));
    const [first] = (live.data.peek() as Guarded).todos_1;
    // Not selected for these variables: the guard says so.
    expect(() => first!.text).toThrow(/selects it only under a condition/);
    details.value = true;
    expect(isStale(live)).toBe(true);
    expect(first!.text).toBeUndefined();
    await until(() => expect(live.loading.peek()).toBe(false));
    expect((live.data.peek() as Guarded).todos_1.map((todo) => todo.text)).toEqual(['t1', 't2']);
    stop();
  });

  it('drops the late answer of older variables', async () => {
    details.value = false;
    size.value = 1;
    const server = createServer();
    server.delay = (_number, variables) => (variables.size === 1 ? 60 : 5);
    const live = connect(server.client()).live(guarded, 2);
    const stop = effect(() => void live.data.value);
    await tick();
    size.value = 3;
    await until(() => expect((live.data.peek() as Guarded | undefined)?.more.length).toBe(3));
    await sleep(80);
    expect((live.data.peek() as Guarded).more.length).toBe(3);
    stop();
  });

  it('a changed argument still clears the data, when a variable signal changes with it', async () => {
    details.value = false;
    size.value = 1;
    const server = createServer();
    const limit = signal(1);
    const live = connect(server.client()).live(guarded, limit);
    const stop = effect(() => void live.data.value);
    await until(() => expect(live.loading.peek()).toBe(false));
    batch(() => {
      limit.value = 2;
      size.value = 2;
    });
    expect(live.data.peek()).toBeUndefined();
    await until(() => expect((live.data.peek() as Guarded | undefined)?.todos_1.length).toBe(2));
    stop();
  });

  it('unwatched: reads the variables now, and keeps the argument\'s data stale while nothing is cached for them', async () => {
    details.value = false;
    size.value = 1;
    const server = createServer();
    const api = connect(server.client());
    await api.preload(guarded, 2);
    const live = api.live(guarded, 2);
    expect((live.data.value as Guarded).more.length).toBe(1);
    size.value = 2;
    expect((live.data.value as Guarded).more.length).toBe(1);
    expect(isStale(live)).toBe(true);
    expect(live.loading.value).toBe(true);
    await api.preload(guarded, 2);
    expect((live.data.value as Guarded).more.length).toBe(2);
    expect(isStale(live)).toBe(false);
  });

  it('variables that read the live query itself: one clear error, not a loop, and nothing sent', async () => {
    const server = createServer();
    // `comments({ first: current.data.value?.length })` in a reader of `current` (NOGQL1149 at compile time).
    let self: ReturnType<ReturnType<typeof connect>['live']> | undefined;
    const own: CompiledDefinition = { ...todos, variables: (limit) => [{ limit: (self?.data.value as Todo[] | undefined)?.length ?? limit }, limit] };
    self = connect(server.client()).live(own, 2);
    // Unwatched.
    expect(self.data.value).toBeUndefined();
    expect(self.loading.value).toBe(false);
    expect(self.error.value?.message).toContain('read the live query that runs it');
    // Watched.
    const states: string[] = [];
    const stop = effect(() => void states.push(`${self!.loading.value}:${self!.error.value?.message.slice(0, 40)}`));
    await sleep(20);
    expect(server.requests).toEqual([]);
    expect(self.loading.peek()).toBe(false);
    expect(self.error.peek()!.message).toContain('a query cannot depend on its own result');
    expect(states.length).toBe(1);
    stop();
  });
});

describe('api.live(): what nobody watches', () => {
  it('an unwatched computed reads what api.fetch() put in the cache', async () => {
    const server = createServer();
    const api = connect(server.client());
    const live = api.live(todos, 2);
    const count = computed(() => (live.data.value as Todo[] | undefined)?.length ?? 0);
    expect(count.value).toBe(0);
    await api.fetch(todos, 2, { requestPolicy: 'cache-first' });
    expect(count.value).toBe(2);
    expect(live.loading.value).toBe(false);
  });

  it.each([['the document cache', true], ['Graphcache', graphcache({})]] as const)(
    'with %s, an unwatched read with nothing new in the cache is the same object and writes nothing',
    async (_name, cache) => {
      const server = createServer();
      const api = connect(server.client(cache));
      const live = api.live(todos, 2);
      const stop = effect(() => void live.data.value);
      await until(() => expect(texts(live.data.peek())).toBe('t1 t2'));
      stop();
      await tick();
      const first = live.data.value;
      expect(live.data.value).toBe(first);
      let runs = 0;
      const count = computed(() => (runs++, (live.data.value as Todo[] | undefined)?.length));
      expect(count.value).toBe(2);
      expect(count.value).toBe(2);
      void live.data.value;
      expect(count.value).toBe(2);
      expect(runs).toBe(1);
    },
  );

  it.each([['the document cache', (): true => true], ['Graphcache', () => graphcache()]] as const)(
    'with %s, an unwatched computed follows a signal argument to what the cache has for it, and sends nothing',
    async (_name, cache) => {
      const server = createServer();
      const api = connect(server.client(cache()));
      await api.fetch(todos, 1);
      await api.fetch(todos, 2);
      const limit = signal(1);
      const live = api.live(todos, limit);
      const count = computed(() => (live.data.value as Todo[] | undefined)?.length);
      const busy = computed(() => live.loading.value);
      expect(count.value).toBe(1);
      limit.value = 2;
      expect(count.value).toBe(2);
      expect(busy.value).toBe(false);
      limit.value = 1;
      expect(count.value).toBe(1);
      await tick();
      expect(server.requests).toHaveLength(2);
    },
  );

  it('an unwatched computed follows a signal the variables read, keeping the argument\'s data stale until the cache has the new variables', async () => {
    const size = signal(1);
    const sized: CompiledDefinition = { ...todos, arity: 0, variables: () => [{ limit: size.value }, undefined] };
    const server = createServer();
    const api = connect(server.client());
    await api.fetch(sized);
    const live = api.live(sized);
    const count = computed(() => (live.data.value as Todo[] | undefined)?.length);
    const stale = computed(() => (live.data.value, isStale(live)));
    const busy = computed(() => live.loading.value);
    expect(count.value).toBe(1);
    expect(stale.value).toBe(false);
    expect(busy.value).toBe(false);
    size.value = 2;
    expect(count.value).toBe(1);
    expect(stale.value).toBe(true);
    expect(busy.value).toBe(true);
    await api.fetch(todos, 2);
    expect(count.value).toBe(2);
    expect(stale.value).toBe(false);
    expect(busy.value).toBe(false);
    expect(server.requests).toHaveLength(2);
  });

  it('an unwatched computed over an argument nothing is cached for reads no data and starts nothing (keepPrevious keeps the previous data, stale); a subscriber starts it', async () => {
    const server = createServer();
    const api = connect(server.client());
    await api.fetch(todos, 1);
    const limit = signal(1);
    const plain = api.live(todos, limit);
    const kept = api.live(todos, limit, { keepPrevious: true });
    const plainText = computed(() => texts(plain.data.value));
    const keptText = computed(() => `${texts(kept.data.value)}:${kept.loading.value}`);
    expect(plainText.value).toBe('t1');
    expect(keptText.value).toBe('t1:false');
    limit.value = 3;
    expect(plainText.value).toBeUndefined();
    expect(plain.loading.value).toBe(true);
    expect(keptText.value).toBe('t1:true');
    expect(isStale(kept)).toBe(true);
    await sleep(10);
    expect(server.requests).toHaveLength(1);
    // A subscriber starts the argument now, once for both.
    const stop = effect(() => void plainText.value);
    await until(() => expect(plainText.value).toBe('t1 t2 t3'));
    expect(keptText.value).toBe('t1 t2 t3:false');
    expect(server.requests).toHaveLength(2);
    stop();
  });

  it('dispose() during the first load settles the signals: not loading, no data, and nothing is started by a read after it', async () => {
    const server = createServer();
    server.delay = () => 30;
    const live = connect(server.client()).live(todos, 2);
    const stop = effect(() => void live.data.value);
    await sleep(5);
    live.dispose();
    expect(live.loading.peek()).toBe(false);
    await sleep(60);
    expect(live.data.value).toBeUndefined();
    expect(live.loading.value).toBe(false);
    expect(live.error.value).toBeUndefined();
    stop();
    const again = effect(() => void live.data.value);
    await sleep(40);
    expect(server.requests.length).toBe(1);
    again();
  });
});

describe('api.live(): what refetch() learns with nothing subscribed', () => {
  const caches = [['document cache', (): true => true], ['Graphcache', () => graphcache()]] as const;
  const kinds = caches.flatMap(([name, cache]) => [[name, 'a GraphQL error', cache, false], [name, 'a network error', cache, true]] as const);

  it.each(kinds)('%s, %s: the data stays, the error shows (also to an unwatched computed), and a refetch that succeeds clears it', async (_name, _kind, cache, network) => {
    const server = createServer();
    const api = connect(server.client(cache()));
    await api.fetch(todos, 1);
    const live = api.live(todos, 1);
    const failure = computed(() => live.error.value?.message);
    expect(texts(live.data.peek())).toBe('t1');
    expect(failure.value).toBeUndefined();
    server.fail = 1;
    server.network = network;
    await expect(refetch(live)).rejects.toThrow('The server is down');
    expect(texts(live.data.peek())).toBe('t1');
    expect(live.loading.peek()).toBe(false);
    expect(live.error.peek()?.message).toContain('The server is down');
    expect(failure.value).toContain('The server is down');
    // Read again, it stays: nothing newer came.
    expect(live.error.value?.message).toContain('The server is down');
    server.revise('!');
    await refetch(live);
    expect(live.error.peek()).toBeUndefined();
    expect(failure.value).toBeUndefined();
    expect(texts(live.data.peek())).toBe('t1!');
  });

  it.each(caches)('data with errors (%s): partial shows it with the error, strict keeps the data it had and shows the error', async (_name, cache) => {
    const server = createServer();
    const api = connect(server.client(cache()));
    await api.fetch(todos, 2);
    const strict = api.live(todos, 2);
    const partial = api.live(todos, 2, { partial: true });
    expect(texts(strict.data.peek())).toBe('t1 t2');
    server.revise('!');
    server.partialFailure = true;
    await expect(refetch(strict)).rejects.toThrow('Text resolver failed');
    expect(texts(strict.data.value)).toBe('t1 t2');
    expect(strict.error.value?.message).toContain('Text resolver failed');
    await expect(refetch(partial)).rejects.toThrow('Text resolver failed');
    expect(texts(partial.data.value)).toBe(' t2!');
    expect(partial.error.value?.message).toContain('Text resolver failed');
    expect(errorsOf(partial.data.peek())).toHaveLength(1);
    expect(server.requests).toHaveLength(3);
  });

  it('a refresh that failed while watched still shows its error to a read after the subscriber left', async () => {
    const server = createServer();
    const api = connect(server.client());
    const live = api.live(todos, 1);
    const stop = effect(() => void live.data.value);
    await until(() => expect(texts(live.data.peek())).toBe('t1'));
    server.fail = 1;
    await expect(refetch(live)).rejects.toThrow('The server is down');
    expect(live.error.peek()?.message).toContain('The server is down');
    stop();
    await tick();
    expect(texts(live.data.value)).toBe('t1');
    expect(live.error.value?.message).toContain('The server is down');
  });
});

describe('api.live(): one key is one result, whoever reads it', () => {
  const caches = [['document cache', (): true => true], ['Graphcache', () => graphcache()]] as const;

  it.each(caches)('a failed refetch of one live query shows its error on another of the same key, watched or not, keeping the data (%s)', async (_name, cache) => {
    const server = createServer();
    const api = connect(server.client(cache()));
    const one = api.live(todos, 1);
    const watched = api.live(todos, 1);
    const unwatched = api.live(todos, 1);
    const stops = [effect(() => void one.data.value), effect(() => void watched.data.value)];
    await until(() => expect(texts(watched.data.peek())).toBe('t1'));
    // Nobody observes it: what it shows is read when it is read.
    const shown = computed(() => `${texts(unwatched.data.value) ?? '-'}|${unwatched.loading.value}|${unwatched.error.value?.message ?? ''}`);
    expect(shown.value).toBe('t1|false|');
    server.fail = 1;
    await expect(refetch(one)).rejects.toThrow('The server is down');
    await tick();
    const state = (live: typeof one) => `${texts(live.data.peek()) ?? '-'}|${live.loading.peek()}|${live.error.peek()?.message ?? ''}`;
    expect(state(one)).toMatch(/^t1\|false\|.*The server is down/);
    expect(state(watched)).toBe(state(one));
    expect(shown.value).toBe(state(one));
    // An answer without errors is that key's result again, for every reader.
    server.revise('!');
    await refetch(watched);
    await tick();
    expect(state(one)).toBe('t1!|false|');
    expect(state(watched)).toBe('t1!|false|');
    expect(shown.value).toBe('t1!|false|');
    for (const stop of stops) stop();
  });

  it.each(caches)('a first load that failed elsewhere (api.fetch) shows its error on a live query nobody observes: no data, not loading (%s)', async (_name, cache) => {
    const server = createServer();
    const api = connect(server.client(cache()));
    const unwatched = api.live(todos, 2);
    expect([unwatched.data.peek(), unwatched.loading.peek()]).toEqual([undefined, true]);
    server.fail = 1;
    await expect(api.fetch(todos, 2)).rejects.toThrow('The server is down');
    expect(unwatched.data.value).toBeUndefined();
    expect(unwatched.loading.value).toBe(false);
    expect(unwatched.error.value?.message).toContain('The server is down');
    // A subscriber asks again, as it would after any failure: and the answer replaces the error.
    const stop = effect(() => void unwatched.data.value);
    await until(() => expect(texts(unwatched.data.peek())).toBe('t1 t2'));
    expect(unwatched.error.peek()).toBeUndefined();
    stop();
  });
});

describe('api.live(): the request of refetch() is let go of with the live query', () => {
  /** A client whose second and later requests wait for `release`, and record their abort signal. */
  function held(cache: () => Exchange) {
    const signals: AbortSignal[] = [];
    let requests = 0;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const answer = (text: string) => Response.json({ data: { todos_1: [{ __typename: 'Todo', id: 't1', text }] } });
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [cache(), fetchExchange],
      fetch: async (_url, init) => {
        if (++requests === 1) return answer('before');
        signals.push(init!.signal!);
        await released;
        return answer('after');
      },
    });
    return { client, signals, release };
  }
  const caches = [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const;

  it.each(caches)('dispose() lets go of a refetch made while subscribed: the fetch aborts and the promise rejects with an AbortError (%s)', async (_name, cache) => {
    const { client, signals, release } = held(cache);
    const live = connect(client).live(todos, 1);
    const stop = effect(() => void live.data.value);
    await until(() => expect(texts(live.data.peek())).toBe('before'));
    const pending = refetch(live);
    await until(() => expect(signals).toHaveLength(1));
    stop();
    live.dispose();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(signals[0]!.aborted).toBe(true);
    expect(live.loading.peek()).toBe(false);
    release();
  });

  it.each(caches)('the last subscriber leaving lets go of it too; leaving and coming back in the same turn does not (%s)', async (_name, cache) => {
    const { client, signals, release } = held(cache);
    const live = connect(client).live(todos, 1);
    let stop = effect(() => void live.data.value);
    await until(() => expect(texts(live.data.peek())).toBe('before'));
    const first = refetch(live);
    await until(() => expect(signals).toHaveLength(1));
    // StrictMode: away and back before the microtask.
    stop();
    stop = effect(() => void live.data.value);
    await tick();
    expect(signals[0]!.aborted).toBe(false);
    stop();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(signals[0]!.aborted).toBe(true);
    release();
    live.dispose();
  });

  it.each(caches)('a refetch made with nothing subscribed is let go of by dispose() only, not by a subscriber that comes and goes (%s)', async (_name, cache) => {
    const { client, signals, release } = held(cache);
    const api = connect(client);
    await api.fetch(todos, 1);
    const live = api.live(todos, 1);
    expect(texts(live.data.peek())).toBe('before');
    const pending = refetch(live);
    await until(() => expect(signals).toHaveLength(1));
    const stop = effect(() => void live.data.value);
    await tick();
    stop();
    await tick();
    await tick();
    expect(signals[0]!.aborted).toBe(false);
    live.dispose();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(signals[0]!.aborted).toBe(true);
    release();
  });

  it.each(caches)('a refetch answered before the live query goes resolves, with the data in the signals (%s)', async (_name, cache) => {
    const { client, signals, release } = held(cache);
    const live = connect(client).live(todos, 1);
    const stop = effect(() => void live.data.value);
    await until(() => expect(texts(live.data.peek())).toBe('before'));
    const pending = refetch(live);
    await until(() => expect(signals).toHaveLength(1));
    release();
    await pending;
    expect(texts(live.data.peek())).toBe('after');
    stop();
    live.dispose();
  });
});

describe('api.live(): refetch() shares a request of the key on its way', () => {
  /** A client whose second and later requests wait for `release`. */
  function held(cache: () => Exchange) {
    let requests = 0;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const answer = (text: string) => Response.json({ data: { todos_1: [{ __typename: 'Todo', id: 't1', text }] } });
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [cache(), fetchExchange],
      fetch: async () => {
        if (++requests === 1) return answer('before');
        await released;
        return answer('after');
      },
    });
    return { client, release, requests: () => requests };
  }
  const caches = [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const;

  // Forced: another reader's network-only request of the key is held; refetch(live) takes its
  // answer and sends nothing, subscribed or not, as refetch(query) and refetch(feed) do. (With
  // nothing subscribed urql shares it itself; subscribed, it handed the live query's result out
  // again as stale, and would send one more.)
  it.each(caches.flatMap(([name, cache]) => [[name, 'subscribed', cache] as const, [name, 'with nothing subscribed', cache] as const]))(
    'refetch(live) while a request of its key is on its way takes its answer (%s, %s)',
    async (_name, how, cache) => {
      const { client, release, requests } = held(cache);
      const api = connect(client);
      const live = api.live(todos, 1);
      const stop = how === 'subscribed' ? effect(() => void live.data.value) : undefined;
      if (stop) await until(() => expect(texts(live.data.peek())).toBe('before'));
      else await api.fetch(todos, 1);
      const other = client.query(toDocument(artifact), { limit: 1 }, { requestPolicy: 'network-only' }).subscribe(() => {});
      try {
        await until(() => expect(requests()).toBe(2));
        const pending = refetch(live);
        await tick();
        release();
        await pending;
        expect(texts(live.data.peek())).toBe('after');
        expect(requests()).toBe(2);
      } finally {
        release();
        other.unsubscribe();
        stop?.();
        live.dispose();
      }
    },
  );
});

describe('mockLive() of @nogql/runtime/testing', () => {
  it('shows a fixture in the signals without a request, and gives the live query back to its client when undone', async () => {
    const server = createServer();
    const { client, operations } = counted(server);
    const todo = connect(client).live(todos, 2);
    const seen: unknown[] = [];
    const stop = effect(() => void seen.push([todo.loading.value, texts(todo.data.value), todo.error.value?.message]));
    const restore = mockLive(todo, mock<Todo[]>([{ text: 'mocked' }]));
    expect(todo.data.value).toEqual([{ text: 'mocked' }]);
    expect(todo.loading.value).toBe(false);
    // Read through the fixture: a field it lacks throws, naming it.
    expect(() => (todo.data.value as Todo[])[0]!.id).toThrow('the fixture passed to mock() has no "id"');
    mockLive(todo, undefined, { error: new Error('down') });
    expect([todo.data.value, todo.loading.value, todo.error.value?.message]).toEqual([undefined, false, 'down']);
    await refetch(todo);
    restore();
    // Undone: the subscriber's request starts again.
    await until(() => expect(texts(todo.data.peek())).toBe('t1 t2'));
    stop();
    // The first request, ended by the mock, and the one after it: none while mocked.
    expect(operations.length).toBe(2);
    expect(seen).toContainEqual([false, 'mocked', undefined]);
    expect(seen).toContainEqual([false, undefined, 'down']);
  });

  it('is undone by restoreLive(), and takes only a live query', () => {
    const todo = connect(createServer().client()).live(todos, 2);
    mockLive(todo, []);
    expect(todo.data.value).toEqual([]);
    restoreLive();
    expect(todo.data.peek()).toBeUndefined();
    expect(todo.loading.peek()).toBe(true);
    expect(() => mockLive({ data: signal(1), loading: signal(false), error: signal(undefined), dispose() {} } as never, 1)).toThrow('mockLive() takes what api.live() returns');
  });
});

describe('api.live(): the context option', () => {
  it('goes with every request it makes (the first, a changed argument, refetch) and with the cache reads, with the definition\'s typenames', async () => {
    const server = createServer();
    const seen: { policy: string | undefined; url: string; typenames: readonly string[] | undefined }[] = [];
    const client = server.client(true, [
      mapExchange({
        onOperation: (operation) => void (operation.kind === 'query' && seen.push({
          policy: operation.context.requestPolicy,
          url: (operation.context as { marker?: string }).marker ?? '',
          typenames: operation.context.additionalTypenames,
        })),
      }),
    ]);
    const limit = signal(1);
    const todo = connect(client).live(todos, limit, { context: { marker: 'live', additionalTypenames: ['User'] } as never });
    expect(todo.data.peek()).toBeUndefined();
    const stop = effect(() => void todo.data.value);
    await until(() => expect(texts(todo.data.peek())).toBe('t1'));
    limit.value = 2;
    await until(() => expect(texts(todo.data.peek())).toBe('t1 t2'));
    await refetch(todo);
    stop();
    expect(seen.length).toBeGreaterThanOrEqual(4);
    for (const operation of seen) {
      expect(operation.url).toBe('live');
      expect(operation.typenames).toEqual(['Todo', 'User']);
    }
    expect(seen.map((operation) => operation.policy)).toContain('cache-only');
    expect(seen.map((operation) => operation.policy)).toContain('network-only');
  });
});

describe('api.live(): a response with neither data nor errors', () => {
  /** `defineQuery((query) => query.viewer.name)`: one request, answered as `respond` says. */
  const viewer: CompiledDefinition = {
    arity: 0,
    artifact: { kind: 'query', name: 'LiveEmptyQuery', id: 'live-empty', document: 'query LiveEmptyQuery { viewer { __typename id name } }', typenames: ['User'] },
    variables: () => [{}, undefined],
    read: (data) => (data as { viewer: { name: string } }).viewer.name,
  };
  const ada = { data: { viewer: { __typename: 'User', id: '1', name: 'Ada' } } };
  const setup = (cache: () => Exchange) => {
    const server = { response: { data: null } as unknown, requests: 0 };
    const api = connect({
      url: 'http://localhost/graphql',
      exchanges: [cache(), fetchExchange],
      fetch: async () => {
        server.requests++;
        return Response.json(server.response);
      },
    });
    return { server, api };
  };

  it.each([['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const)(
    'is a failure (%s): a first load sets error and stops loading, refetch rejects, and asks again',
    async (_name, cache) => {
      const { server, api } = setup(cache);
      const current = api.live(viewer);
      const stop = effect(() => void current.data.value);
      try {
        await until(() => expect(current.error.peek()?.message).toMatch(/LiveEmptyQuery failed.*neither data nor errors/));
        expect(current.loading.peek()).toBe(false);
        expect(current.data.peek()).toBeUndefined();
        await expect(refetch(current)).rejects.toThrow(/neither data nor errors/);
        expect(current.loading.peek()).toBe(false);
        server.response = ada;
        await refetch(current);
        await until(() => expect(current.data.peek()).toBe('Ada'));
        expect(current.error.peek()).toBeUndefined();
        expect(server.requests).toBe(3);
      } finally {
        stop();
        current.dispose();
      }
    },
  );

  it.each([['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const)(
    'is a failed refresh (%s): the data stays, error is set, refetch rejects',
    async (_name, cache) => {
      const { server, api } = setup(cache);
      server.response = ada;
      const current = api.live(viewer);
      const stop = effect(() => void current.data.value);
      try {
        await until(() => expect(current.data.peek()).toBe('Ada'));
        server.response = { data: null };
        await expect(refetch(current)).rejects.toThrow(/neither data nor errors/);
        await until(() => expect(current.error.peek()?.message).toMatch(/neither data nor errors/));
        expect(current.data.peek()).toBe('Ada');
        expect(current.loading.peek()).toBe(false);
      } finally {
        stop();
        current.dispose();
      }
    },
  );

  it.each([['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const)(
    'is never what an unwatched read or a new reader takes from the cache (%s)',
    async (_name, cache) => {
      const { server, api } = setup(cache);
      await expect(api.fetch(viewer)).rejects.toThrow(/neither data nor errors/);
      const current = api.live(viewer);
      expect(current.data.peek()).toBeUndefined();
      server.response = ada;
      const stop = effect(() => void current.data.value);
      try {
        await until(() => expect(current.data.peek()).toBe('Ada'));
        expect(server.requests).toBe(2);
      } finally {
        stop();
        current.dispose();
      }
    },
  );
});

describe('api.live(): errors a cache kept the data of', () => {
  /** `defineQuery((query) => query.viewer)`, reading `friends.name`: a failed name bubbles up to the nullable viewer. */
  const viewer: CompiledDefinition = {
    arity: 0,
    artifact: { kind: 'query', name: 'CachedLivePartialQuery', id: 'cached-live-partial', document: 'query CachedLivePartialQuery { viewer { __typename id friends { name } } }', typenames: ['User'] },
    variables: () => [{}, undefined],
    read: (data) => (data as { viewer: unknown }).viewer,
  };
  const setup = () => {
    const server = { requests: 0 };
    const api = connect({
      url: 'http://localhost/graphql',
      exchanges: [graphcache(), fetchExchange],
      fetch: async () => {
        server.requests++;
        return Response.json({ data: { viewer: null }, errors: [{ message: 'Name unavailable', path: ['viewer', 'friends', 0, 'name'] }] });
      },
    });
    return { server, api };
  };
  const loadPartially = async (api: ReturnType<typeof setup>['api']) => {
    const first = api.live(viewer, { partial: true });
    const stop = effect(() => void first.data.value);
    try {
      await until(() => expect(errorsOf(first).map(({ message }) => message)).toEqual(['Name unavailable']));
    } finally {
      stop();
      first.dispose();
    }
  };

  it('Graphcache: new strict and partial readers of the cached result get its errors, with one request in all', async () => {
    const { server, api } = setup();
    await loadPartially(api);
    const strict = api.live(viewer);
    const partial = api.live(viewer, { partial: true });
    // Read before anything observes them: never the cached data without its errors.
    expect(strict.data.peek()).toBeUndefined();
    expect(partial.data.peek() === undefined || errorsOf(partial.data.peek()).length === 1).toBe(true);
    const stops = [effect(() => void strict.data.value), effect(() => void partial.data.value)];
    try {
      await until(() => expect(strict.loading.peek()).toBe(false));
      expect(server.requests).toBe(1);
      expect(strict.data.peek()).toBeUndefined();
      expect(strict.error.peek()?.message).toContain('Name unavailable');
      expect(partial.data.peek()).toBeNull();
      expect(errorsOf(partial).map(({ message }) => message)).toEqual(['Name unavailable']);
    } finally {
      for (const stop of stops) stop();
      strict.dispose();
      partial.dispose();
    }
  });

  it('Graphcache: api.fetch, api.query and api.watch reading the cache after a live query get its errors', async () => {
    const { server, api } = setup();
    await loadPartially(api);
    await expect(api.fetch(viewer, { requestPolicy: 'cache-first' })).rejects.toThrow('Name unavailable');
    await expect(api.query(viewer.artifact, () => [{}, undefined] as const, viewer.read, { requestPolicy: 'cache-first' })).rejects.toThrow('Name unavailable');
    const states: { error?: Error }[] = [];
    const stop = api.watch(viewer, (state: { error?: Error }) => states.push(state));
    try {
      await until(() => expect(states.at(-1)?.error?.message).toContain('Name unavailable'));
    } finally {
      stop();
    }
    expect(server.requests).toBe(1);
  });
});

describe('api.live(): kept data shows the overlays pending now', () => {
  type Row = { id: string; done: boolean };
  const rows: CompiledDefinition = {
    arity: 1,
    artifact: optimisticQuery('KeptLiveQuery', 'query KeptLiveQuery($limit: Int) { todos(limit: $limit) { __typename id done } }'),
    variables: (limit) => [{ limit }, limit],
    read: (data) => (data as { todos: Row[] }).todos,
  };
  /** The limit is read by the variables only: a change of it keeps the data, stale, without `keepPrevious`. */
  const width = signal(1);
  const widthRows: CompiledDefinition = {
    arity: 0,
    artifact: optimisticQuery('KeptWidthQuery', 'query KeptWidthQuery($limit: Int) { todos(limit: $limit) { __typename id done } }'),
    variables: () => [{ limit: width.value }, undefined],
    read: (data) => (data as { todos: Row[] }).todos,
  };
  const toggle: OperationArtifact = {
    kind: 'mutation',
    name: 'KeptToggleMutation',
    id: 'kept-toggle',
    document: 'mutation KeptToggleMutation($id: ID!) { toggleTodo(id: $id) { __typename id done } }',
    typenames: ['Todo'],
    optimistic: { keys: { Todo: ['id'] } },
  };
  const changed: OperationArtifact = {
    kind: 'subscription',
    name: 'KeptChangedSubscription',
    id: 'kept-changed',
    document: 'subscription KeptChangedSubscription { todoChanged { __typename id done } }',
    typenames: ['Todo'],
    entities: { Todo: { keys: ['id'], fields: ['done'] } },
  };
  const caches = [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const;

  /**
   * A live query of `t1` shown, a pending optimistic toggle of it, then something that keeps
   * the data on screen while a held request loads: `how` says what.
   */
  const scenario = async (cache: () => Exchange, how: 'keepPrevious' | 'variables' | 'failed refresh', outcome: 'fails' | 'succeeds') => {
    const server = createOptimisticServer();
    const answer = gate();
    const mutation = gate();
    let holding = false;
    server.hold = ({ operation }) => (operation === toggle.name ? mutation.promise : holding && operation !== toggle.name ? answer.promise : undefined);
    server.fail = ({ operation }) => (operation === toggle.name && outcome === 'fails') || (how === 'failed refresh' && holding && operation !== toggle.name);
    const api = connect(server.client(cache()));
    width.value = 1;
    const limit = signal(1);
    const live = how === 'variables' ? api.live(widthRows) : api.live(rows, limit, { keepPrevious: true });
    const text = () => showTodos((live.data.value as Row[] | undefined) ?? []);
    const stop = effect(() => void text());
    try {
      await until(() => expect(text()).toBe('t1:o'));
      const done = api.mutation(toggle, 'toggleTodo', { id: 't1' }, { optimistic: { id: 't1', done: true } }).then(() => 'confirmed', () => 'failed');
      await until(() => expect(text()).toBe('t1:x'));
      holding = true;
      let refreshing: Promise<unknown> | undefined;
      if (how === 'keepPrevious') limit.value = 2;
      else if (how === 'variables') width.value = 2;
      else refreshing = refetch(live).catch(() => 'refresh failed');
      if (how !== 'failed refresh') expect(isStale(live)).toBe(true);
      expect(text()).toBe('t1:x');
      if (refreshing) {
        answer.release();
        expect(await refreshing).toBe('refresh failed');
        expect(text()).toBe('t1:x');
        holding = false;
      }
      mutation.release();
      expect(await done).toBe(outcome === 'fails' ? 'failed' : 'confirmed');
      // The data kept on screen is the server's with the overlays pending now.
      await until(() => expect(text()).toBe(outcome === 'fails' ? 't1:o' : 't1:x'));
      if (outcome === 'fails') expect(overlayCount(api.client)).toBe(0);
      if (how !== 'failed refresh') {
        expect(live.loading.value).toBe(true);
        expect(isStale(live)).toBe(true);
        answer.release();
        await until(() => expect(text()).toBe(outcome === 'fails' ? 't1:o t2:o' : 't1:x t2:o'));
      }
      await until(() => expect(overlayCount(api.client)).toBe(0));
    } finally {
      answer.release();
      mutation.release();
      stop();
      live.dispose();
    }
  };

  for (const how of ['keepPrevious', 'variables', 'failed refresh'] as const) {
    for (const outcome of ['fails', 'succeeds'] as const) {
      it.each(caches)(`${how}: a mutation that ${outcome} while the data is kept (%s)`, async (_name, cache) => {
        await scenario(cache, how, outcome);
      });
    }
  }

  it.each(caches)('keepPrevious: a subscription event patches the data kept while the new argument loads (%s)', async (_name, cache) => {
    const server = createOptimisticServer();
    const answer = gate();
    server.hold = ({ variables }) => (variables.limit === 2 ? answer.promise : undefined);
    let sink: { next(result: ExecutionResult): void } | undefined;
    const api = connect(server.client(cache(), subscriptionExchange({ forwardSubscription: () => ({ subscribe: (observer) => ((sink = observer), { unsubscribe: () => {} }) }) })));
    const limit = signal(1);
    const live = api.live(rows, limit, { keepPrevious: true });
    const text = () => showTodos((live.data.value as Row[] | undefined) ?? []);
    const stop = effect(() => void text());
    const events = (api.subscription(changed, 'todoChanged') as AsyncIterable<Row>)[Symbol.asyncIterator]();
    try {
      await until(() => expect(text()).toBe('t1:o'));
      const event = events.next();
      limit.value = 2;
      expect(isStale(live)).toBe(true);
      await until(() => expect(sink).toBeDefined());
      sink!.next({ data: { todoChanged: { __typename: 'Todo', id: 't1', done: true } } });
      expect((await event).value).toEqual({ __typename: 'Todo', id: 't1', done: true });
      await until(() => expect(text()).toBe('t1:x'));
      expect(isStale(live)).toBe(true);
    } finally {
      answer.release();
      void events.return?.();
      stop();
      live.dispose();
    }
  });

  it.each(caches)('api.watch: the previous argument\'s data kept while another loads takes back a failed optimistic value (%s)', async (_name, cache) => {
    const server = createOptimisticServer();
    const answer = gate();
    const mutation = gate();
    server.hold = ({ operation, variables }) => (operation === toggle.name ? mutation.promise : variables.limit === 2 ? answer.promise : undefined);
    server.fail = ({ operation }) => operation === toggle.name;
    const api = connect(server.client(cache()));
    const texts: string[] = [];
    const watching = api.watch(rows, 1, (state: { data?: unknown }) => texts.push(showTodos((state.data as Row[] | undefined) ?? [])));
    try {
      await until(() => expect(texts.at(-1)).toBe('t1:o'));
      const done = api.mutation(toggle, 'toggleTodo', { id: 't1' }, { optimistic: { id: 't1', done: true } }).catch(() => 'failed');
      await until(() => expect(texts.at(-1)).toBe('t1:x'));
      watching.update(2);
      expect(texts.at(-1)).toBe('t1:x');
      mutation.release();
      expect(await done).toBe('failed');
      await until(() => expect(texts.at(-1)).toBe('t1:o'));
      answer.release();
      await until(() => expect(texts.at(-1)).toBe('t1:o t2:o'));
    } finally {
      answer.release();
      mutation.release();
      watching();
    }
  });

  it.each(caches)('unwatched: the data kept for a new argument takes back a failed optimistic value (%s)', async (_name, cache) => {
    const server = createOptimisticServer();
    const mutation = gate();
    server.hold = ({ operation }) => (operation === toggle.name ? mutation.promise : undefined);
    server.fail = ({ operation }) => operation === toggle.name;
    const api = connect(server.client(cache()));
    const limit = signal(1);
    const live = api.live(rows, limit, { keepPrevious: true });
    const text = () => showTodos((live.data.value as Row[] | undefined) ?? []);
    const stop = effect(() => void text());
    await until(() => expect(text()).toBe('t1:o'));
    const done = api.mutation(toggle, 'toggleTodo', { id: 't1' }, { optimistic: { id: 't1', done: true } }).catch(() => 'failed');
    await until(() => expect(text()).toBe('t1:x'));
    stop();
    await tick();
    // Nothing observes it: a read shows the argument's data, kept, for an argument nothing is cached for.
    limit.value = 3;
    expect(text()).toBe('t1:x');
    expect(isStale(live)).toBe(true);
    mutation.release();
    expect(await done).toBe('failed');
    expect(text()).toBe('t1:o');
    live.dispose();
  });
});

describe('a response requested before a mutation settled', () => {
  type Todo = { done: boolean };
  const pending: CompiledDefinition = {
    arity: 0,
    artifact: { kind: 'query', name: 'PendingTodoQuery', id: 'pending-todo', document: 'query PendingTodoQuery { todo { __typename id done } }', typenames: ['Todo'] },
    variables: () => [{}, undefined],
    read: (data) => (data as { todo: Todo }).todo,
  };
  const toggle: OperationArtifact = {
    kind: 'mutation',
    name: 'ConfirmTodoMutation',
    id: 'confirm-todo',
    document: 'mutation ConfirmTodoMutation { toggleTodo { __typename id done } }',
    typenames: ['Todo'],
    entities: { Todo: { keys: ['id'], fields: ['done'] } },
    optimistic: { keys: { Todo: ['id'] } },
  };
  const caches = [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const;
  /**
   * A response whose body arrives a while after its headers, as over a real network (the
   * Next.js server's requests to its own route): urql delivers the answer once it is all in.
   */
  const bodyLater = (response: Response) =>
    new Response(new ReadableStream({
      async start(controller) {
        const text = await response.text();
        await new Promise((resolve) => setTimeout(resolve, 15));
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    }), { headers: response.headers });
  /** The first query is held until `release()`; the server answers it with the state it had when it arrived. */
  const setup = (cache: () => Exchange, slowBodies = false) => {
    const answer = (response: Response) => (slowBodies ? bodyLater(response) : response);
    const server = { queries: 0, archived: false, release: () => {} };
    const first = new Promise<void>((resolve) => (server.release = resolve));
    const todo = (done: boolean) => ({ __typename: 'Todo', id: 't1', done });
    const api = connect({
      url: 'http://localhost/graphql',
      exchanges: [cache(), fetchExchange],
      preferGetMethod: false,
      fetch: async (_url, init) => {
        if (JSON.parse(String(init?.body)).operationName === toggle.name) {
          server.archived = true;
          return answer(Response.json({ data: { toggleTodo: todo(server.archived) } }));
        }
        const snapshot = todo(server.archived);
        if (++server.queries === 1) await first;
        return answer(Response.json({ data: { todo: snapshot } }));
      },
    });
    const mutate = () => api.mutation(toggle, 'toggleTodo', {}, { optimistic: { id: 't1', done: true }, refetch: false });
    return { server, api, mutate };
  };

  it.each([...caches.map(([name, cache]) => [name, cache, false] as const), ...caches.map(([name, cache]) => [`${name}, bodies after their headers`, cache, true] as const)])(
    'api.fetch after a mutation settled asks once: its request went out after it (%s)', async (_name, cache, slowBodies) => {
    const { server, api } = setup(cache, slowBodies);
    server.release();
    expect(((await api.fetch(pending)) as Todo).done).toBe(false);
    await api.mutation(toggle, 'toggleTodo', {}, { refetch: false });
    expect(((await api.fetch(pending)) as Todo).done).toBe(true);
    await api.mutation(toggle, 'toggleTodo', {}, { optimistic: { id: 't1', done: true }, refetch: false });
    expect(((await api.fetch(pending)) as Todo).done).toBe(true);
    expect(server.queries).toBe(3);
  });

  it.each(caches)('a live query\'s first load never shows data older than the mutation\'s result (%s)', async (_name, cache) => {
    const { server, api, mutate } = setup(cache);
    const live = api.live(pending);
    const done = () => (live.data.value as Todo | undefined)?.done;
    const seen: (boolean | undefined)[] = [];
    const stop = effect(() => void seen.push(done()));
    try {
      await until(() => expect(server.queries).toBe(1));
      expect(done()).toBeUndefined();
      await mutate();
      server.release();
      await until(() => expect(live.loading.peek()).toBe(false));
      await until(() => expect(overlayCount(api.client)).toBe(0));
      await until(() => expect(done()).toBe(true));
      expect(seen).not.toContain(false);
    } finally {
      server.release();
      stop();
      live.dispose();
    }
  });

  it.each(caches)('api.watch\'s first state never shows data older than the mutation\'s result (%s)', async (_name, cache) => {
    const { server, api, mutate } = setup(cache);
    const seen: (boolean | undefined)[] = [];
    const stop = api.watch(pending, (state: { data?: unknown }) => seen.push((state.data as Todo | undefined)?.done));
    try {
      await until(() => expect(server.queries).toBe(1));
      await mutate();
      server.release();
      await until(() => expect(seen.at(-1)).toBe(true));
      await until(() => expect(overlayCount(api.client)).toBe(0));
      expect(seen).not.toContain(false);
    } finally {
      server.release();
      stop();
    }
  });

  it.each(caches)('api.fetch resolves with data no older than the mutation\'s result (%s)', async (_name, cache) => {
    const { server, api, mutate } = setup(cache);
    const fetching = api.fetch(pending);
    await until(() => expect(server.queries).toBe(1));
    await mutate();
    server.release();
    expect(await fetching).toEqual({ __typename: 'Todo', id: 't1', done: true });
  });
});

/**
 * Two edits of one object, the second answered first: once both have answered, the
 * live query shows the server's last word and no overlay is left. With a refetch that is
 * what the server holds; with `refetch: false`, the answer that arrived last (the client
 * cannot see the order the server ran them in). urql's document cache never has a
 * result: there, with nothing refetched, the last word's overlay stays while it is shown.
 */
describe('api.live(): two overlapping edits answered in reverse', () => {
  const definition: CompiledDefinition = {
    arity: 0,
    artifact: { kind: 'query', name: 'OverlappingEditsQuery', id: 'overlapping-edits', document: 'query OverlappingEditsQuery { todo { __typename id done } }', typenames: ['Todo'] },
    variables: () => [{}, undefined],
    read: (data) => (data as { todo: { done: boolean } }).todo,
  };
  const edit: OperationArtifact = {
    kind: 'mutation',
    name: 'SetDoneMutation',
    id: 'set-done',
    document: 'mutation SetDoneMutation($done: Boolean!) { setDone(done: $done) { __typename id done } }',
    typenames: ['Todo'],
    entities: { Todo: { keys: ['id'], fields: ['done'] } },
    optimistic: { keys: { Todo: ['id'] } },
  };
  const gate = () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => (release = resolve));
    return { wait, release };
  };
  describe.each([['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const)('%s', (cacheName, cache) => {
    it.each([
      ['run as called, the default refetch', undefined, false],
      ['run as called, refetch: false', false, false],
      ["run as called, refetch: ['Todo']", ['Todo'], false],
      ['run as answered, the default refetch', undefined, true],
      ['run as answered, refetch: false', false, true],
      ["run as answered, refetch: ['Todo']", ['Todo'], true],
    ] as const)('settles on the last word (%s)', async (_mode, refetchOption, runOnReply) => {
      const replies = [gate(), gate()];
      const orders: boolean[] = [];
      let serverValue = false;
      const todo = (done: boolean) => ({ __typename: 'Todo', id: 't1', done });
      const client = new Client({
        url: 'http://localhost/graphql',
        exchanges: [cache(), fetchExchange],
        preferGetMethod: false,
        fetch: async (_url, init) => {
          const input = JSON.parse(String(init?.body)) as { operationName: string; variables: { done: boolean } };
          if (input.operationName === edit.name) {
            const index = orders.push(input.variables.done) - 1;
            if (!runOnReply) serverValue = input.variables.done;
            await replies[index]!.wait;
            if (runOnReply) serverValue = input.variables.done;
            return Response.json({ data: { setDone: todo(input.variables.done) } });
          }
          return Response.json({ data: { todo: todo(serverValue) } });
        },
      });
      const api = connect(client);
      const live = api.live(definition);
      const shown = () => (live.data.value as { done: boolean } | undefined)?.done;
      const stop = effect(() => void shown());
      const pending: Promise<unknown>[] = [];
      const start = (done: boolean) =>
        api.mutation(edit, 'setDone', { done }, { optimistic: { id: 't1', done }, ...(refetchOption === undefined ? {} : { refetch: refetchOption }) } as never);
      try {
        await until(() => expect(shown()).toBe(false));
        pending.push(start(true));
        await until(() => expect(orders).toEqual([true]));
        expect(shown()).toBe(true);
        pending.push(start(false));
        await until(() => expect(orders).toEqual([true, false]));
        expect(shown()).toBe(false);
        replies[1]!.release();
        await pending[1];
        expect(shown()).toBe(false);
        replies[0]!.release();
        await pending[0];
        expect(serverValue).toBe(runOnReply);
        // Without a refetch, the answer that arrived last: the first edit's.
        const last = refetchOption === false ? true : serverValue;
        const overlays = refetchOption === false && cacheName === 'document cache' ? 1 : 0;
        await until(() => expect({ shown: shown(), overlays: overlayCount(client) }).toEqual({ shown: last, overlays }));
      } finally {
        for (const reply of replies) reply.release();
        stop();
        live.dispose();
        await Promise.allSettled(pending);
      }
    });
  });
});
