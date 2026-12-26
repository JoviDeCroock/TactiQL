/**
 * A live query that was just subscribed to is loading until its first result or error:
 * there is no moment, from the first subscriber on, in which it is not loading and shows
 * neither data nor an error (a component would show an empty screen for a frame). The
 * server holds each answer until the test releases it, so the states are seen in order
 * however busy the machine is. Both caches; a client given directly and one in a signal.
 */
import { effect, signal } from '@preact/signals-core';
import type { Client, Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { describe, expect, it } from 'vitest';
import { connect, type Live } from '../src/signals.ts';
import { createServer, until } from './scenarios.ts';
import { todos, texts } from './session.ts';

const caches = [
  ['document cache', true],
  ['Graphcache', () => graphcache()],
] as const;

/** Every state the live query is in, read at once after each change, and at each step of the test. */
function record(list: Live<unknown>) {
  const states: string[] = [];
  const now = () => {
    const data = list.data.peek();
    if (data !== undefined) return `data ${texts(data)}`;
    if (list.error.peek()) return 'error';
    return list.loading.peek() ? 'loading' : 'EMPTY';
  };
  return { states, now, push: () => void states.push(now()) };
}

describe.each(caches)('a live query from its first subscriber: %s', (_name, cache) => {
  const clientWith = () => {
    const server = createServer();
    let release: (() => void) | undefined;
    server.hold = () => new Promise<void>((resolve) => (release = resolve));
    const client = server.client(cache === true ? true : (cache as () => Exchange)());
    return { server, client, release: () => release?.(), held: () => release !== undefined };
  };

  it.each([
    ['given a client', false],
    ['given a signal of clients', true],
  ] as const)('%s: loading until the first answer, never empty', async (_how, inSignal) => {
    const { client, release, held } = clientWith();
    const api = inSignal ? connect(signal<Client | null>(client)) : connect(client);
    const list = api.live(todos, 2);
    const seen = record(list);
    // The way the dev-server test reads it: subscribe to data alone, then read loading.
    const stop = list.data.subscribe(seen.push);
    seen.push();
    for (let step = 0; step < 5; step++) {
      await Promise.resolve();
      seen.push();
    }
    await until(() => expect(held()).toBe(true));
    seen.push();
    release();
    await until(() => expect(seen.now()).toBe('data t1 t2'));
    stop();
    expect(seen.states.filter((state) => state === 'EMPTY')).toEqual([]);
    expect(seen.states[0]).toBe('loading');
  });

  it('an effect over all three signals sees loading, then the data', async () => {
    const { client, release, held } = clientWith();
    const list = connect(client).live(todos, 2);
    const seen = record(list);
    const stop = effect(() => {
      void list.data.value;
      void list.loading.value;
      void list.error.value;
      seen.push();
    });
    await until(() => expect(held()).toBe(true));
    release();
    await until(() => expect(seen.now()).toBe('data t1 t2'));
    stop();
    expect(seen.states).toEqual(['loading', 'data t1 t2']);
  });
});
