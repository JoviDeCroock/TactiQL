/**
 * `api.live()`: what nobody watches, `refetch()` (its errors, the requests it shares and lets go of), and answers with
 * errors or without data.
 */
import { computed, effect, signal } from '@preact/signals-core';
import { cacheExchange, Client, fetchExchange, type Exchange } from '@urql/core';
import { describe, expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { toDocument } from '../src/index.ts';
import { connect, errorsOf, isStale, refetch } from '../src/signals.ts';
import { artifact, sleep, texts, tick, todos, type Todo } from './live-todos.ts';
import { createServer, until } from './scenarios.ts';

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

  it.each([
    ['the document cache', true],
    ['Graphcache', graphcache({})],
  ] as const)(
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

  it.each([
    ['the document cache', (): true => true],
    ['Graphcache', () => graphcache()],
  ] as const)(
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

  it("an unwatched computed follows a signal the variables read, keeping the argument's data stale until the cache has the new variables", async () => {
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
  const caches = [
    ['document cache', (): true => true],
    ['Graphcache', () => graphcache()],
  ] as const;
  const kinds = caches.flatMap(
    ([name, cache]) =>
      [
        [name, 'a GraphQL error', cache, false],
        [name, 'a network error', cache, true],
      ] as const,
  );

  it.each(kinds)(
    '%s, %s: the data stays, the error shows (also to an unwatched computed), and a refetch that succeeds clears it',
    async (_name, _kind, cache, network) => {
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
    },
  );

  it.each(caches)(
    'data with errors (%s): partial shows it with the error, strict keeps the data it had and shows the error',
    async (_name, cache) => {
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
    },
  );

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
  const caches = [
    ['document cache', (): true => true],
    ['Graphcache', () => graphcache()],
  ] as const;

  it.each(caches)(
    'a failed refetch of one live query shows its error on another of the same key, watched or not, keeping the data (%s)',
    async (_name, cache) => {
      const server = createServer();
      const api = connect(server.client(cache()));
      const one = api.live(todos, 1);
      const watched = api.live(todos, 1);
      const unwatched = api.live(todos, 1);
      const stops = [effect(() => void one.data.value), effect(() => void watched.data.value)];
      await until(() => expect(texts(watched.data.peek())).toBe('t1'));
      // Nobody observes it: what it shows is read when it is read.
      const shown = computed(
        () =>
          `${texts(unwatched.data.value) ?? '-'}|${unwatched.loading.value}|${unwatched.error.value?.message ?? ''}`,
      );
      expect(shown.value).toBe('t1|false|');
      server.fail = 1;
      await expect(refetch(one)).rejects.toThrow('The server is down');
      await tick();
      const state = (live: typeof one) =>
        `${texts(live.data.peek()) ?? '-'}|${live.loading.peek()}|${live.error.peek()?.message ?? ''}`;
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
    },
  );

  it.each(caches)(
    'a first load that failed elsewhere (api.fetch) shows its error on a live query nobody observes: no data, not loading (%s)',
    async (_name, cache) => {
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
    },
  );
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
  const caches = [
    ['document cache', () => cacheExchange],
    ['Graphcache', () => graphcache()],
  ] as const;

  it.each(caches)(
    'dispose() lets go of a refetch made while subscribed: the fetch aborts and the promise rejects with an AbortError (%s)',
    async (_name, cache) => {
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
    },
  );

  it.each(caches)(
    'the last subscriber leaving lets go of it too; leaving and coming back in the same turn does not (%s)',
    async (_name, cache) => {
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
    },
  );

  it.each(caches)(
    'a refetch made with nothing subscribed is let go of by dispose() only, not by a subscriber that comes and goes (%s)',
    async (_name, cache) => {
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
    },
  );

  it.each(caches)(
    'a refetch answered before the live query goes resolves, with the data in the signals (%s)',
    async (_name, cache) => {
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
    },
  );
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
  const caches = [
    ['document cache', () => cacheExchange],
    ['Graphcache', () => graphcache()],
  ] as const;

  // Forced: another reader's network-only request of the key is held; refetch(live) takes its
  // answer and sends nothing, subscribed or not, as refetch(query) and refetch(feed) do. (With
  // nothing subscribed urql shares it itself; subscribed, it handed the live query's result out
  // again as stale, and would send one more.)
  it.each(
    caches.flatMap(([name, cache]) => [
      [name, 'subscribed', cache] as const,
      [name, 'with nothing subscribed', cache] as const,
    ]),
  )('refetch(live) while a request of its key is on its way takes its answer (%s, %s)', async (_name, how, cache) => {
    const { client, release, requests } = held(cache);
    const api = connect(client);
    const live = api.live(todos, 1);
    const stop = how === 'subscribed' ? effect(() => void live.data.value) : undefined;
    if (stop) await until(() => expect(texts(live.data.peek())).toBe('before'));
    else await api.fetch(todos, 1);
    const other = client
      .query(toDocument(artifact), { limit: 1 }, { requestPolicy: 'network-only' })
      .subscribe(() => {});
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
  });

  it.each(caches)("a second live reader's read of the cache does not settle a refetch (%s)", async (_name, cache) => {
    const { client, release, requests } = held(cache);
    const api = connect(client);
    const live = api.live(todos, 1);
    const other = api.live(todos, 1);
    const stop = effect(() => void live.data.value);
    try {
      await until(() => expect(texts(live.data.peek())).toBe('before'));
      let settled = false;
      const pending = refetch(live, { requestPolicy: 'cache-and-network' }).then(() => (settled = true));
      expect(texts(other.data.peek())).toBe('before');
      await until(() => expect(requests()).toBe(2));
      expect({ settled, value: texts(live.data.peek()) }).toEqual({ settled: false, value: 'before' });
      release();
      await pending;
      expect(texts(live.data.peek())).toBe('after');
    } finally {
      release();
      stop();
      live.dispose();
      other.dispose();
    }
  });
});

describe('api.live(): a response with neither data nor errors', () => {
  /** `defineQuery((query) => query.viewer.name)`: one request, answered as `respond` says. */
  const viewer: CompiledDefinition = {
    arity: 0,
    artifact: {
      kind: 'query',
      name: 'LiveEmptyQuery',
      id: 'live-empty',
      document: 'query LiveEmptyQuery { viewer { __typename id name } }',
      typenames: ['User'],
    },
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

  it.each([
    ['document cache', () => cacheExchange],
    ['Graphcache', () => graphcache()],
  ] as const)(
    'is a failure (%s): a first load sets error and stops loading, refetch rejects, and asks again',
    async (_name, cache) => {
      const { server, api } = setup(cache);
      const current = api.live(viewer);
      const stop = effect(() => void current.data.value);
      try {
        await until(() =>
          expect(current.error.peek()?.message).toMatch(/LiveEmptyQuery failed.*neither data nor errors/),
        );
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

  it.each([
    ['document cache', () => cacheExchange],
    ['Graphcache', () => graphcache()],
  ] as const)('is a failed refresh (%s): the data stays, error is set, refetch rejects', async (_name, cache) => {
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
  });

  it.each([
    ['document cache', () => cacheExchange],
    ['Graphcache', () => graphcache()],
  ] as const)('is never what an unwatched read or a new reader takes from the cache (%s)', async (_name, cache) => {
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
  });
});

describe('api.live(): errors a cache kept the data of', () => {
  /** `defineQuery((query) => query.viewer)`, reading `friends.name`: a failed name bubbles up to the nullable viewer. */
  const viewer: CompiledDefinition = {
    arity: 0,
    artifact: {
      kind: 'query',
      name: 'CachedLivePartialQuery',
      id: 'cached-live-partial',
      document: 'query CachedLivePartialQuery { viewer { __typename id friends { name } } }',
      typenames: ['User'],
    },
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
        return Response.json({
          data: { viewer: null },
          errors: [{ message: 'Name unavailable', path: ['viewer', 'friends', 0, 'name'] }],
        });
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
    await expect(
      api.query(viewer.artifact, () => [{}, undefined] as const, viewer.read, { requestPolicy: 'cache-first' }),
    ).rejects.toThrow('Name unavailable');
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
