/**
 * Errors that end a subscription: an error always wins over the end of the stream. The
 * async iterator of `connect(client).subscription` rejects its pending `next()`, and a
 * component's `startSubscription` throws to its boundary. A last payload with errors and
 * no data, data with errors followed by the end, an error as the first payload, a
 * network error in the middle of the stream, and a payload with neither data nor errors;
 * React and Preact, urql's document cache and Graphcache.
 */
import { Window } from 'happy-dom';
import { Client, cacheExchange, subscriptionExchange, type ExecutionResult } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { connect } from '../src/client.ts';
import type { OperationArtifact } from '../src/index.ts';
import { steady, until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
const react = await import('react');
const reactDOM = await import('react-dom/client');
const preact = await import('preact');

const tick: OperationArtifact = {
  kind: 'subscription',
  name: 'TerminalTickSubscription',
  id: 'terminal-tick',
  document: 'subscription TerminalTickSubscription { tick }',
};

type Sink = { next(result: ExecutionResult): void; error(error: unknown): void; complete(): void };

/** How the stream goes after its first event (`1`), or from the start when `first` is false. */
const endings: [name: string, first: boolean, end: (sink: Sink) => void, message: string][] = [
  [
    'a last payload with errors and no data',
    false,
    (sink) => {
      sink.next({ errors: [{ message: 'terminal error' }], hasNext: false });
      sink.complete();
    },
    '[GraphQL] terminal error',
  ],
  [
    'data with errors, then the end of the stream',
    false,
    (sink) => {
      sink.next({ data: { tick: 2 }, errors: [{ message: 'partial event' }] });
      sink.complete();
    },
    '[GraphQL] partial event',
  ],
  [
    'an error as the very first payload',
    true,
    (sink) => {
      sink.next({ errors: [{ message: 'refused' }], hasNext: false });
      sink.complete();
    },
    '[GraphQL] refused',
  ],
  [
    'a network error in the middle of the stream',
    false,
    (sink) => sink.error(new TypeError('connection lost')),
    '[Network] connection lost',
  ],
  // A payload with neither data nor errors is a failure, as a query's response is.
  [
    'an event with neither data nor errors',
    false,
    (sink) => sink.next({ data: null } as ExecutionResult),
    '[Network] The response has neither data nor errors.',
  ],
  [
    'a first event with neither data nor errors',
    true,
    (sink) => sink.next({ data: null } as ExecutionResult),
    '[Network] The response has neither data nor errors.',
  ],
];

const clear: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of clear.splice(0)) cleanup();
});

describe.each(['react', 'preact'] as const)('%s', (framework) => {
  const jsx = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;

  describe.each([
    ['document cache', () => cacheExchange],
    ['Graphcache', () => graphcache()],
  ] as const)('%s', (_cache, cache) => {
    it.each(endings)('%s rejects the pending read and reaches the boundary', async (_name, first, end, message) => {
      const bindings = framework === 'react' ? await import('../src/react.ts') : await import('../src/preact.ts');
      // The component and the iterator each on a client of its own: two streams, each fed the same.
      const sinks: Sink[] = [];
      const make = () =>
        new Client({
          url: 'http://localhost/graphql',
          exchanges: [
            cache(),
            subscriptionExchange({
              forwardSubscription: () => ({
                subscribe(sink) {
                  sinks.push(sink as Sink);
                  return { unsubscribe() {} };
                },
              }),
            }),
          ],
        });
      const client = make();
      function Ticks() {
        const subscribe = bindings.startSubscription() as (...args: unknown[]) => number | undefined;
        const value = subscribe(tick, 'tick');
        return jsx('p', null, value === undefined ? 'waiting' : String(value));
      }
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = framework === 'react' ? reactDOM.createRoot(container) : undefined;
      const tree = jsx(
        bindings.Provider,
        { value: client },
        jsx(
          bindings.QueryBoundary,
          { fallback: (error: Error) => jsx('p', null, `failed: ${error.message}`) },
          jsx(Ticks),
        ),
      );
      if (root) root.render(tree);
      else preact.render(tree, container);
      clear.push(() => {
        if (root) root.unmount();
        else preact.render(null, container);
        container.remove();
      });

      await until(() => expect(sinks).toHaveLength(1));
      const iterator = (connect(make()).subscription(tick, 'tick') as AsyncIterable<number>)[Symbol.asyncIterator]();
      clear.push(() => void iterator.return?.());
      const reading = iterator.next();
      await until(() => expect(sinks).toHaveLength(2));
      await until(() => expect(container.textContent).toBe('waiting'));
      const send = (result: ExecutionResult) => sinks.forEach((sink) => sink.next(result));
      let pending = reading;
      if (!first) {
        send({ data: { tick: 1 } });
        expect(await reading).toEqual({ value: 1, done: false });
        await until(() => expect(container.textContent).toBe('1'));
        pending = iterator.next();
      }
      const outcome = pending.then(
        (result) => ({ result }),
        (error: Error) => ({ error: error.message }),
      );
      for (const sink of sinks) end(sink);
      expect(await outcome).toEqual({ error: message });
      await until(() => expect(container.textContent).toBe(`failed: ${message}`));
      // The error was read once: the stream is over after it.
      expect(await iterator.next()).toEqual({ value: undefined, done: true });
    });

    it('the end of the stream is not another event: a reducer counts each event once', async () => {
      const bindings = framework === 'react' ? await import('../src/react.ts') : await import('../src/preact.ts');
      const sinks: Sink[] = [];
      const make = () =>
        new Client({
          url: 'http://localhost/graphql',
          exchanges: [
            cache(),
            subscriptionExchange({
              forwardSubscription: () => ({
                subscribe(sink) {
                  sinks.push(sink as Sink);
                  return { unsubscribe() {} };
                },
              }),
            }),
          ],
        });
      const client = make();
      function Count() {
        const subscribe = bindings.startSubscription() as (...args: unknown[]) => number | undefined;
        return jsx('p', null, `events: ${subscribe(tick, 'tick', undefined, (count = 0) => count + 1) ?? 0}`);
      }
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = framework === 'react' ? reactDOM.createRoot(container) : undefined;
      const tree = jsx(bindings.Provider, { value: client }, jsx(Count));
      if (root) root.render(tree);
      else preact.render(tree, container);
      clear.push(() => {
        if (root) root.unmount();
        else preact.render(null, container);
        container.remove();
      });
      await until(() => expect(sinks).toHaveLength(1));
      const received: number[] = [];
      const loop = (async () => {
        for await (const event of connect(make()).subscription(tick, 'tick') as AsyncIterable<number>)
          received.push(event);
      })();
      await until(() => expect(sinks).toHaveLength(2));
      // The same value twice is two events; the end is none.
      for (const sink of sinks) {
        sink.next({ data: { tick: 1 } });
        sink.next({ data: { tick: 1 } });
        sink.complete();
      }
      await loop;
      expect(received).toEqual([1, 1]);
      await until(() => expect(container.textContent).toBe('events: 2'));
      await steady(() => expect(container.textContent).toBe('events: 2'));
    });
  });
});
