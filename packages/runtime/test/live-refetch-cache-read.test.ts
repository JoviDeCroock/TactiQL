/**
 * A second live reader's read of the cache does not settle a cache-and-network refetch that is still on its way.
 */
import { effect } from '@preact/signals-core';
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import { connect, refetch } from '../src/signals.ts';
import { until } from './scenarios.ts';

const definition: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    name: 'ConcurrentCacheReadQuery',
    id: 'concurrent-cache-read',
    document: 'query ConcurrentCacheReadQuery { todos(limit: 1) { __typename id text } }',
    typenames: ['Todo'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { todos: { text: string }[] }).todos,
};

it.each([
  ['document cache', () => cacheExchange],
  ['Graphcache', () => graphcache()],
] as const)('a second live reader cannot resolve a refetch with old cached data (%s)', async (_name, cache) => {
  let queries = 0;
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const result = (text: string) => Response.json({ data: { todos: [{ __typename: 'Todo', id: 't1', text }] } });
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [cache(), fetchExchange],
    fetch: async () => {
      if (++queries === 1) return result('before');
      await delayed;
      return result('after');
    },
  });
  const api = connect(client);
  const live = api.live(definition);
  const other = api.live(definition);
  const text = (value: unknown) => (value as { text: string }[] | undefined)?.[0]?.text;
  const stop = effect(() => void live.data.value);
  let refresh: Promise<void> | undefined;
  try {
    await until(() => expect(text(live.data.peek())).toBe('before'));
    let settled = false;
    refresh = refetch(live, { requestPolicy: 'cache-and-network' }).then(() => {
      settled = true;
    });
    expect(text(other.data.peek())).toBe('before');
    await until(() => expect(queries).toBe(2));
    expect({ settled, value: text(live.data.peek()) }).toEqual({ settled: false, value: 'before' });
    release();
    await refresh;
    expect(text(live.data.peek())).toBe('after');
  } finally {
    release();
    await refresh;
    stop();
    live.dispose();
    other.dispose();
  }
});
