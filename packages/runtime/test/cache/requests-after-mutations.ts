/**
 * On one cache: the requests a mutation leaves to send: a refreshed second page keeps the confirmed edit,
 * `keepPrevious` data keeps the result, and a list mounted, unmounted or never mounted is asked once,
 * also when an exchange hands its answer on a task later. Run by `suite.ts`, once for each cache.
 */
import type { Exchange, OperationResult } from '@urql/core';
import { expect } from 'vitest';
import { fromPromise, mergeMap, pipe } from 'wonka';
import type { OperationArtifact } from '../../src/index.ts';
import { overlayCount } from '../../src/optimistic.ts';
import { createServer, gate, show, sleep } from '../optimistic.ts';
import { until } from '../scenarios.ts';
import { events, type Mutate, setDone, setDoneOptimistic, type Todo, todosQuery } from './artifacts.ts';
import type { CacheSuite } from './suite.ts';

export function requestsAfterMutations(
  suite: CacheSuite,
  label: CacheSuite['caches'][number][0],
  exchange: CacheSuite['caches'][number][1],
): void {
  const { view, h, bindings, it, app, seen, Todos, Feed, Mutator, Events, text, after, ALL } = suite;
  it(`a refreshed second page keeps the confirmed edit while page one is held (${label})`, async () => {
    const server = createServer();
    const pageOne = gate();
    const mutation = gate();
    const transport = events();
    const client = server.client(exchange(), transport.exchange);
    const screen = h(
      view.StrictMode,
      null,
      app(client, [h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }), h(Events, { key: 'events' })]),
    );
    view.render(screen);
    await until(() => expect(text()).toBe('feed t1:o t2:oevent -'));
    await until(() => expect(transport.sinks).toHaveLength(1));
    await seen.feed!.loadMore();
    await until(() => expect(text()).toBe('feed t1:o t2:o t3:o t4:oevent -'));
    server.hold = ({ operation, variables, after }) => {
      if (operation === 'SetDoneOptimistic') return mutation.promise;
      if (operation === 'Feed_feedPagesQuery' && after && variables.after == null) return pageOne.promise;
    };
    const edited = seen.mutate(
      setDoneOptimistic,
      'setDone',
      { id: 't3', done: true },
      { optimistic: { id: 't3', done: true } },
    );
    try {
      await until(() => expect(text()).toBe('feed t1:o t2:o t3:x t4:oevent -'));
      mutation.release();
      await edited;
      if (label === 'document cache') {
        await until(() => expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(2));
      }
      await until(() => expect(text()).toBe('feed t1:o t2:o t3:x t4:oevent -'));
      await sleep(60);
      expect(text()).toBe('feed t1:o t2:o t3:x t4:oevent -');
    } finally {
      mutation.release();
      pageOne.release();
      await edited;
      view.unmount();
      await until(() => expect(transport.sinks).toHaveLength(0));
      await until(() => expect(overlayCount(client)).toBe(0));
    }
  });

  it(`keepPrevious: a mutation's result stays on the previous argument's data while the new one loads (${label})`, async () => {
    const server = createServer();
    const next = gate();
    server.hold = ({ operation, variables }) =>
      operation === 'TodosQuery' && variables.limit === 4 ? next.promise : undefined;
    const texts: string[] = [];
    function Kept({ limit }: { limit: number }) {
      const data = (
        bindings.startQuery as (artifact: OperationArtifact, variables: object, options: object) => { todos: Todo[] }
      )(todosQuery, { limit }, { keepPrevious: true });
      texts.push(show(data.todos));
      return h('p', null, show(data.todos));
    }
    const client = server.client(exchange());
    const render = (limit: number) =>
      view.render(app(client, [h(Kept, { key: 'kept', limit }), h(Mutator, { key: 'mutator' })]));
    try {
      render(3);
      await until(() => expect(text()).toBe('t1:o t2:o t3:o'));
      render(4);
      await until(() => expect(server.requests.some(({ variables }) => variables.limit === 4)).toBe(true));
      await seen.mutate(setDone, 'setDone', { id: 't1', done: true }, { refetch: false });
      await until(() => expect(text()).toBe('t1:x t2:o t3:o'));
      texts.length = 0;
      await sleep(60);
      next.release();
      await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o'));
      // Its answer predates the mutation: asked again (the staleness rule), and the overlay goes once that is in.
      await until(() => expect(overlayCount(client)).toBe(0), 1000);
      expect(text()).toBe('t1:x t2:o t3:o t4:o');
      expect(texts.filter((shown) => shown.includes('t1:o'))).toEqual([]);
    } finally {
      next.release();
    }
  });

  it(`a cold mount before any mutation makes one request (${label})`, async () => {
    const server = createServer();
    const client = server.client(exchange());
    suite.run++;
    view.render(h(view.StrictMode, null, app(client, [h(Todos, { key: 'todos' })])));
    await until(() => expect(text()).toBe(ALL));
    await sleep(50);
    expect(server.requests.map(({ operation }) => operation)).toEqual(['TodosQuery']);
  });

  for (const mode of ['default', 'false', 'types'] as const) {
    for (const phase of ['mounted', 'unmounted', 'never mounted'] as const) {
      // The mode decides what a mounted list asks; one that is not mounted asks when it mounts, in every mode.
      if (phase !== 'mounted' && mode !== 'default') continue;
      it(`one request for a ${phase} list after a mutation with ${mode} refetch (${label})`, async () => {
        suite.run++;
        seen.mutate = undefined as unknown as Mutate;
        const server = createServer();
        const client = server.client(exchange());
        const render = (showList: boolean) =>
          view.render(
            h(
              view.StrictMode,
              null,
              app(client, [h(Mutator, { key: 'mutator' }), ...(showList ? [h(Todos, { key: 'todos' })] : [])]),
            ),
          );
        render(phase !== 'never mounted');
        await until(() => expect(seen.mutate).toBeTypeOf('function'));
        if (phase !== 'never mounted') await until(() => expect(text()).toBe(ALL));
        if (phase === 'unmounted') {
          render(false);
          await until(() => expect(text()).toBe(''));
        }
        await seen.mutate(
          setDone,
          'setDone',
          { id: 't1', done: true },
          mode === 'default' ? undefined : { refetch: mode === 'false' ? false : ['Todo'] },
        );
        const requests = () =>
          server.requests.filter(({ operation }) => operation === 'TodosQuery').map(({ after }) => after);
        const changed = 't1:x t2:o t3:o t4:o t5:o';
        if (phase === 'mounted') {
          await until(() => expect(text()).toBe(changed));
          await sleep(45);
          if (mode === 'types' || (mode === 'default' && label === 'document cache'))
            expect(requests()).toEqual([0, 1]);
          else if (label === 'Graphcache') expect(requests()).toEqual([0]);
          else expect([1, 2]).toContain(requests().length);
        } else {
          await sleep(45);
          expect(requests()).toEqual(phase === 'unmounted' ? [0] : []);
          render(true);
          await until(() => expect(text()).toBe(changed));
          await until(() => expect(requests()).toEqual(phase === 'unmounted' ? [0, 1] : [1]));
          await sleep(45);
          expect(requests()).toEqual(phase === 'unmounted' ? [0, 1] : [1]);
        }
      });
    }
  }

  // An exchange between the cache and the network that hands each answer on a task later, as
  // an auth, retry or persisted-queries exchange can: the answer still counts for its request,
  // sent after the mutation, and the list is not asked again (it was, once its body had been
  // read a task before the answer came out).
  for (const phase of ['unmounted', 'never mounted'] as const) {
    it(`one request for a ${phase} list after a mutation, its answer handed on a task late (${label})`, async () => {
      suite.run++;
      seen.mutate = undefined as unknown as Mutate;
      const server = createServer();
      const late: Exchange =
        ({ forward }) =>
        (operations$) =>
          pipe(
            forward(operations$),
            mergeMap((result) =>
              fromPromise(new Promise<OperationResult>((resolve) => setTimeout(() => resolve(result), 0))),
            ),
          );
      const client = server.client(exchange(), late);
      const render = (showList: boolean) =>
        view.render(
          h(
            view.StrictMode,
            null,
            app(client, [h(Mutator, { key: 'mutator' }), ...(showList ? [h(Todos, { key: 'todos' })] : [])]),
          ),
        );
      render(phase === 'unmounted');
      await until(() => expect(seen.mutate).toBeTypeOf('function'));
      if (phase === 'unmounted') {
        await until(() => expect(text()).toBe(ALL));
        render(false);
        await until(() => expect(text()).toBe(''));
      }
      await seen.mutate(setDone, 'setDone', { id: 't1', done: true });
      const requests = () =>
        server.requests.filter(({ operation }) => operation === 'TodosQuery').map(({ after }) => after);
      const expected = phase === 'unmounted' ? [0, 1] : [1];
      await sleep(45);
      render(true);
      await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
      await until(() => expect(requests()).toEqual(expected));
      await sleep(45);
      expect(requests()).toEqual(expected);
    });
  }
}
