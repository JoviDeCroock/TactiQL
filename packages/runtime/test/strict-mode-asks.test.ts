/**
 * A mutation that settles between the commit that shows a query or a feed and that commit's passive effects: what it
 * asks again is what it asks when it settles later, no request more or less. StrictMode takes each view away and mounts
 * it again in those effects, and a feed sends nothing before them. The order is forced: the mutation's result is held
 * and handed over in a layout effect of the commit, and `order` says it came first; what tactiql puts off to the next
 * task (a timer of 0 ms) runs before the effects, or after them. React only: Preact has no StrictMode, and the feed's
 * part of it is the same code.
 */
import { cacheExchange, type Exchange, type OperationResult } from '@urql/core';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import { filter, makeSubject, merge, pipe } from 'wonka';
import { normalizedCache } from '../src/graphcache.ts';
import type { OperationArtifact, Pages } from '../src/index.ts';
import {
  archivePlain,
  type Connection,
  feedQuery,
  type Mutate,
  setDone,
  setDoneKeyOnly,
  type Todo,
  todosQuery,
} from './cache/artifacts.ts';
import { createServer, show, sleep } from './optimistic.ts';
import { until } from './scenarios.ts';

// react-dom decides whether it can use the DOM when it loads, so the window comes first.
const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const { createElement, Fragment, StrictMode, Suspense, useEffect, useLayoutEffect } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Provider, startMutation, startPages, startQuery } = await import('../src/react.ts');

const caches: [string, () => Exchange][] = [
  ['document cache', () => cacheExchange],
  ['Graphcache', () => normalizedCache()],
];

/** Holds a mutation's result, once the network answered, until `settle()` hands it to the cache at once. */
function settledByHand() {
  const held: OperationResult[] = [];
  const { source, next } = makeSubject<OperationResult>();
  const exchange: Exchange =
    ({ forward }) =>
    (operations$) =>
      merge([
        source,
        pipe(
          forward(operations$),
          filter((result) => result.operation.kind !== 'mutation' || !held.push(result)),
        ),
      ]);
  return { exchange, held, settle: () => held.splice(0).forEach(next) };
}

// With the lists and fields the compiler writes: the rule decides by them what a result leaves to ask.
const READS = { open: ['[Todo]'], reads: { Todo: ['done'] } };
const listed: OperationArtifact = { ...todosQuery, ...READS };
const paged: OperationArtifact = { ...feedQuery, ...READS, pagedBy: ['after', 'first'] };

function List() {
  const data = (startQuery as (artifact: OperationArtifact, variables: object) => { todos: Todo[] })(listed, {
    limit: 2,
  });
  return createElement('p', null, show(data.todos));
}
function Feed() {
  const feed = (startPages as (...args: unknown[]) => Pages<Connection>)(
    paged,
    (after: string | null = null) => [{ first: 2, after }, after],
    (data: { todoPages: Connection }) => data.todoPages,
    (page: Connection) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
  );
  return createElement('p', null, show(feed.pages.flatMap((page) => page.edges.map(({ node }) => node))));
}

/** The mutations, with how often each cache asks a mounted query or feed again after it. */
const mutations = {
  "whose result holds the todo's fields": {
    run: (mutate: Mutate) => mutate(setDone, 'setDone', { id: 't1', done: true }),
    asks: { 'document cache': 1, Graphcache: 0 },
  },
  "whose result holds the todo's id only": {
    run: (mutate: Mutate) => mutate(setDoneKeyOnly, 'setDone', { id: 't1', done: true }),
    asks: { 'document cache': 1, Graphcache: 0 },
  },
  'that names the type to refetch': {
    run: (mutate: Mutate) => mutate(archivePlain, 'archive', { id: 't1' }, { refetch: ['Todo'] }),
    asks: { 'document cache': 1, Graphcache: 1 },
  },
} as const;

/** `setTimeout` with the timers of 0 ms run at once, before React's effects (scheduled on `setImmediate`), or well after them. */
const timer = globalThis.setTimeout;
const orders = {
  'the timers first': (callback: () => void, ms?: number) =>
    ms ? timer(callback, ms) : (queueMicrotask(callback), timer(() => {}, 0)),
  'the effects first': (callback: () => void, ms?: number) => timer(callback, ms || 15),
};

describe.each(caches)('a mutation that settles before the effects of a commit (%s)', (label, exchange) => {
  for (const [screen, Screen, { name: operation }] of [
    ['query', List, listed],
    ['feed', Feed, paged],
  ] as const) {
    for (const [which, { run, asks }] of Object.entries(mutations)) {
      const times = asks[label as keyof typeof asks];
      it.each([
        ['the timers first', false],
        ['the timers first', true],
        ['the effects first', false],
        ['the effects first', true],
      ] as const)(
        `asks a ${screen} again ${times ? 'once' : 'never'} after one ${which} (%s, StrictMode: %s)`,
        async (first, strict) => {
          const server = createServer();
          const { exchange: byHand, held, settle } = settledByHand();
          const client = server.client(exchange(), byHand);
          const element = window.document.createElement('div');
          const root = createRoot(element as unknown as HTMLElement);
          let mutate = undefined as unknown as Mutate;
          const order: string[] = [];
          function Mutator() {
            mutate = startMutation() as unknown as Mutate;
            return null;
          }
          /** After the screen in the tree: its layout effect runs once the screen registered, in the same commit. */
          function Settles() {
            useLayoutEffect(settle, []);
            useEffect(() => void order.push('effects'), []);
            return null;
          }
          const render = (shown: boolean) => {
            const tree = createElement(
              Provider,
              { value: client } as never,
              createElement(Mutator),
              createElement(
                Suspense,
                { fallback: 'Loading' },
                shown && createElement(Fragment, null, createElement(Screen), createElement(Settles)),
              ),
            );
            root.render(strict ? createElement(StrictMode, null, tree) : tree);
          };
          const requests = () => server.requests.filter((request) => request.operation === operation).length;
          try {
            render(true);
            await until(() => expect(element.textContent).toBe('t1:o t2:o'));
            render(false);
            await until(() => expect(element.textContent).toBe(''));
            const settled = run(mutate).then(() => order.push('settled'));
            await until(() => expect(held).toHaveLength(1));
            order.length = 0;
            globalThis.setTimeout = orders[first] as typeof setTimeout;
            render(true);
            await settled;
            await until(() => expect(requests()).toBeGreaterThan(times));
            // Nothing more follows.
            await sleep(60);
            expect(order.slice(0, 2)).toEqual(['settled', 'effects']);
            expect(requests()).toBe(1 + times);
            // A result with the id only says nothing of `done`: Graphcache leaves the query as it is.
            const known = times || run === mutations["whose result holds the todo's fields"].run;
            await until(() => expect(element.textContent).toBe(known ? 't1:x t2:o' : 't1:o t2:o'));
          } finally {
            globalThis.setTimeout = timer;
            root.unmount();
          }
        },
      );
    }
  }
});
