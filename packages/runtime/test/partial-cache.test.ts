/**
 * What a schema-aware Graphcache has of a query in part (`cacheOutcome: 'partial'`) is not
 * the query's answer: definitions (`api.fetch`, `api.preload`, `api.watch`) and live
 * queries wait for the whole result, or report the failure of its request. The components'
 * side runs in `scenarios/partial-cache.ts`.
 */
import { effect } from '@preact/signals-core';
import { describe, expect, it } from 'vitest';
import { connect as connectCore, type CompiledDefinition, type WatchState } from '../src/client.ts';
import type { OperationArtifact } from '../src/index.ts';
import { connect } from '../src/signals.ts';
import { createServer, schemaGraphcache, until } from './scenarios.ts';

interface Todo {
  id: string;
  text: string;
  price?: string | null;
}

const query = (name: string, document: string): OperationArtifact => ({
  kind: 'query',
  name,
  id: name,
  document,
  typenames: ['Todo'],
});

/** `defineQuery((query, limit: number) => query.todos({ limit }))`, read for `text`. */
const todos: CompiledDefinition = {
  artifact: query(
    'queries_todosQuery',
    'query queries_todosQuery($limit: Int) { todos_1: todos(limit: $limit) { __typename id text } }',
  ),
  arity: 1,
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos_1: Todo[] }).todos_1,
};

/** The same list read for `price({ currency: 'EUR' })` too: a warm cache has it only in part. */
const prices: CompiledDefinition = {
  artifact: query(
    'queries_pricesQuery',
    'query queries_pricesQuery($limit: Int) { todos_1: todos(limit: $limit) { __typename id text price(currency: "EUR") } }',
  ),
  arity: 1,
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos_1: Todo[] }).todos_1,
};

const shown = (list: unknown) =>
  (list as Todo[] | undefined)?.map((todo) => `${todo.text}=${todo.price ?? '-'}`).join(',');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A client with a schema-aware Graphcache that has `todos(limit: 2)` read for `text`. */
async function warm() {
  const server = createServer();
  const client = server.client(schemaGraphcache());
  await connectCore(client).fetch(todos, 2);
  return { server, client };
}

describe('a definition a schema-aware Graphcache has only in part', () => {
  for (const requestPolicy of ['cache-first', 'network-only'] as const) {
    it(`api.fetch (${requestPolicy}) rejects when its request fails, and resolves with the whole result`, async () => {
      const { server, client } = await warm();
      server.fail = 1;
      await expect(connectCore(client).fetch(prices, 2, { requestPolicy })).rejects.toThrow('The server is down');
      expect(shown(await connectCore(client).fetch(prices, 2, { requestPolicy }))).toBe('t1=1 EUR,t2=2 EUR');
    });
  }

  it('api.preload asks the network for it, as for a request the cache lacks', async () => {
    const { server, client } = await warm();
    const before = server.requests.length;
    await connectCore(client).preload(prices, 2);
    expect(server.requests.length).toBe(before + 1);
  });

  it('api.watch says loading until the whole result is in, and never hands out the part', async () => {
    const { server, client } = await warm();
    server.delay = () => 30;
    const states: WatchState<unknown>[] = [];
    const stop = connectCore(client).watch(prices, 2, (state: WatchState<unknown>) => states.push(state));
    await until(() => expect(shown(states.at(-1)?.data)).toBe('t1=1 EUR,t2=2 EUR'));
    stop();
    expect(states.filter((state) => state.data !== undefined).map((state) => shown(state.data))).toEqual(
      states.filter((state) => state.data !== undefined).map(() => 't1=1 EUR,t2=2 EUR'),
    );
  });

  it('api.watch reports the failure of its request, with no data', async () => {
    const { server, client } = await warm();
    server.fail = 1;
    const states: WatchState<unknown>[] = [];
    const stop = connectCore(client).watch(prices, 2, (state: WatchState<unknown>) => states.push(state));
    await until(() => expect(states.at(-1)?.error?.message).toContain('The server is down'));
    stop();
    expect(states.every((state) => state.data === undefined)).toBe(true);
  });

  it('api.live is loading until the whole result is in, and fails with no data when its request fails', async () => {
    const { server, client } = await warm();
    server.delay = () => 30;
    const live = connect(client).live(prices, 2);
    const seen: (string | undefined)[] = [];
    const stop = effect(() => void seen.push(shown(live.data.value)));
    expect(live.loading.peek()).toBe(true);
    await until(() => expect(shown(live.data.peek())).toBe('t1=1 EUR,t2=2 EUR'));
    stop();
    expect(seen.filter((text) => text !== undefined)).toEqual(['t1=1 EUR,t2=2 EUR']);

    const failing = await warm();
    failing.server.fail = 1;
    const other = connect(failing.client).live(prices, 2);
    const stopOther = effect(() => void other.data.value);
    await until(() => expect(other.error.peek()?.message).toContain('The server is down'));
    expect(other.data.peek()).toBeUndefined();
    stopOther();
    await sleep(0);
  });
});
