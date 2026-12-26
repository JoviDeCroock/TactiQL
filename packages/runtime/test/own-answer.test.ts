/**
 * A request that asks the network takes the network's answer, not another reader's read of
 * the cache. urql hands every result of a key to every subscriber of the key; while a
 * `network-only` request is on its way, a reader that subscribes again to the source it kept
 * (urql's `useQuery` after a render, as `@urql/preact` does) reads the cache, and that hit
 * reached the request as its answer: `api.fetch()` resolved with the old data.
 */
import type { Client } from '@urql/core';
import { effect } from '@preact/signals-core';
import { describe, expect, it } from 'vitest';
import { connect } from '../src/client.ts';
import { toDocument } from '../src/index.ts';
import { connect as connectSignals, refetch } from '../src/signals.ts';
import { createServer, schemaGraphcache, until } from './scenarios.ts';
import { texts, todos } from './session.ts';

const caches = [
  ['document cache', true],
  ['Graphcache', 'graphcache'],
] as const;

/**
 * A component that reads the request `todos(2)` with the policy its client has: it keeps its
 * source, as urql's `useQuery` does, and subscribes to it again after a render.
 */
function reader(client: Client) {
  const source = client.query(toDocument(todos.artifact), { limit: 2 }, { requestPolicy: 'cache-first' });
  let subscription = source.subscribe(() => {});
  return {
    /** A render: the effect lets go of the source and subscribes to it again. */
    render() {
      subscription.unsubscribe();
      subscription = source.subscribe(() => {});
    },
    stop: () => subscription.unsubscribe(),
  };
}

describe.each(caches)('%s', (_name, cache) => {
  const setup = async () => {
    const server = createServer();
    const client = server.client(cache === 'graphcache' ? schemaGraphcache() : true);
    const api = connect(client);
    await api.fetch(todos, 2); // t1 t2 in the cache
    const component = reader(client);
    await until(() => expect(server.requests.length).toBeGreaterThan(0));
    server.revise('x'); // the server says t1x t2x now
    let release!: () => void;
    server.hold = () => new Promise<void>((resolve) => (release = resolve));
    return { server, client, api, component, released: () => release };
  };

  it.each(['network-only', 'cache-and-network'] as const)(
    "api.fetch(%s) resolves with the network's answer when a reader of the request subscribes again meanwhile",
    async (requestPolicy) => {
      const { api, component, released } = await setup();
      const fetched = api.fetch(todos, 2, { requestPolicy });
      await until(() => expect(released()).toBeDefined());
      component.render();
      let early: unknown;
      void fetched.then((data) => (early ??= texts(data)));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(early).toBeUndefined();
      released()();
      expect(texts(await fetched)).toBe('t1x t2x');
      component.stop();
    },
  );

  it('connect(client) with signals: api.fetch() the same', async () => {
    const { client, component, released } = await setup();
    const api = connectSignals(client);
    const fetched = api.fetch(todos, 2, { requestPolicy: 'network-only' });
    await until(() => expect(released()).toBeDefined());
    component.render();
    released()();
    expect(texts(await fetched)).toBe('t1x t2x');
    component.stop();
  });

  it("a live query's refetch() settles with the network's answer, not the cache's", async () => {
    const { client, component, released } = await setup();
    const api = connectSignals(client);
    const list = api.live(todos, 2);
    const stop = effect(() => void list.data.value);
    await until(() => expect(texts(list.data.peek())).toBe('t1 t2'));
    const refetched = refetch(list);
    await until(() => expect(released()).toBeDefined());
    component.render();
    let settledWith: string | undefined;
    void refetched.then(() => (settledWith ??= texts(list.data.peek())));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settledWith).toBeUndefined();
    released()();
    await refetched;
    expect(settledWith).toBe('t1x t2x');
    stop();
    component.stop();
  });
});
