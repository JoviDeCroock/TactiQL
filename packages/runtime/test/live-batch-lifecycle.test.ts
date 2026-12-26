/**
 * A live query whose argument two signals compute: one request per batch, a refetch during it shares it, and each effect cleanup (with dispose) lets go of its request.
 */
import { batch, computed, effect, signal } from '@preact/signals-core';
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import { connect, refetch } from '../src/signals.ts';
import { createServer, until } from './scenarios.ts';

const definition: CompiledDefinition = {
  arity: 1,
  artifact: {
    kind: 'query',
    name: 'LiveBatchTodosQuery',
    id: 'live-batch-todos',
    document: 'query LiveBatchTodosQuery($limit: Int) { todos(limit: $limit) { __typename id text } }',
    typenames: ['Todo'],
  },
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos: { id: string }[] }).todos,
};

const caches = [
  ['document cache', () => cacheExchange],
  ['Graphcache', () => graphcache()],
] as const;

it.each(caches)('batches argument signals and shares a refetch during the new request (%s)', async (_name, cache) => {
  const server = createServer();
  server.delay = (_count, variables) => (variables.limit === 5 ? 35 : 5);
  const api = connect(server.client(cache()));
  const base = signal(1);
  const added = signal(0);
  const live = api.live(
    definition,
    computed(() => base.value + added.value),
  );
  const size = () => (live.data.value as unknown[] | undefined)?.length;
  const seen: (number | undefined)[] = [];
  const stop = effect(() => void seen.push(size()));
  try {
    await until(() => expect(size()).toBe(1));
    batch(() => {
      base.value = 3;
      added.value = 2;
    });
    await until(() => expect(server.requests.map(({ variables }) => variables.limit)).toEqual([1, 5]));
    await refetch(live);
    expect(size()).toBe(5);
    expect(seen).toEqual([undefined, 1, undefined, 5]);
    expect(server.requests.map(({ variables }) => variables.limit)).toEqual([1, 5]);
  } finally {
    stop();
    live.dispose();
  }
});

it.each(caches)(
  'ten effect cleanups release every live transport and stop following arguments (%s)',
  async (_name, cache) => {
    const requests: { signal: AbortSignal; release: (response: Response) => void }[] = [];
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [cache(), fetchExchange],
      fetch: (_url, init) => new Promise<Response>((release) => requests.push({ signal: init!.signal!, release })),
    });
    const api = connect(client);
    const limit = signal(1);
    const shown: unknown[] = [];
    const response = () => Response.json({ data: { todos: [{ __typename: 'Todo', id: 't1', text: 't1' }] } });
    try {
      for (let cycle = 0; cycle < 10; cycle++) {
        const current = api.live(definition, limit);
        const stop = effect(() => void shown.push(current.data.value));
        await until(() => expect(requests).toHaveLength(cycle + 1));
        stop();
        current.dispose();
        await until(() => expect(requests[cycle]!.signal.aborted).toBe(true));
        requests[cycle]!.release(response());
        limit.value++;
        expect(current.data.peek()).toBeUndefined();
        expect(current.loading.peek()).toBe(false);
      }
      await Promise.resolve();
      expect(requests).toHaveLength(10);
      expect(shown).toEqual(Array(10).fill(undefined));
    } finally {
      for (const request of requests) request.release(response());
    }
  },
);
