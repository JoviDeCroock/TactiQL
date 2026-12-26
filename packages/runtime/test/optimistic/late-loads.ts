/**
 * Data from before a mutation: the previous variables' data that `keepPrevious` keeps on screen shows the
 * overlays pending now, and a first load answered after a mutation settled never shows data older than its
 * result. Run by `suite.ts`.
 */
import { cacheExchange, subscriptionExchange, type ExecutionResult } from '@urql/core';
import { describe, expect, it } from 'vitest';
import { connect, type CompiledDefinition } from '../../src/client.ts';
import type { OperationArtifact } from '../../src/index.ts';
import {
  createServer,
  feedQuery,
  gate,
  type Mutate,
  show,
  sleep,
  type Todo,
  todoQuery,
  todosQuery,
  toggleMutation,
} from '../optimistic.ts';
import { painted } from '../preact-frames.ts';
import { until } from '../scenarios.ts';
import type { OptimisticSuite } from './suite.ts';

export function lateLoads(suite: OptimisticSuite): void {
  const {
    view,
    h,
    Suspense,
    startQuery,
    startPages,
    app,
    seen,
    Todos,
    Mutator,
    start,
    text,
    toggle,
    plain,
    Kept,
    caches,
  } = suite;
  for (const outcome of ['fails', 'succeeds'] as const) {
    for (const [cacheName, cache] of caches) {
      it(`keepPrevious: the previous variables' data kept on screen shows the overlays pending now when a mutation ${outcome} (${cacheName})`, async () => {
        const server = createServer();
        const answer = gate();
        const settle = gate();
        const first = suite.run + 1;
        const second = suite.run + 1000;
        server.hold = ({ operation, variables }) =>
          operation === 'ToggleMutation' ? settle.promise : variables.limit === second ? answer.promise : undefined;
        server.fail = ({ operation }) => operation === 'ToggleMutation' && outcome === 'fails';
        const client = start(
          server.client(cache()),
          h(Kept, { key: 'kept', limit: first }),
          h(Mutator, { key: 'mutator' }),
        );
        try {
          await until(() => expect(text()).toBe('t1:o t2:o'));
          const done = toggle('t1', true).then(
            () => 'confirmed',
            () => 'failed',
          );
          await until(() => expect(text()).toBe('t1:x t2:o'));
          view.render(app(client, [h(Kept, { key: 'kept', limit: second }), h(Mutator, { key: 'mutator' })]));
          await until(() => expect(text()).toBe('t1:x t2:o stale'));
          settle.release();
          expect(await done).toBe(outcome === 'fails' ? 'failed' : 'confirmed');
          await until(() => expect(text()).toBe(`${outcome === 'fails' ? 't1:o' : 't1:x'} t2:o stale`));
          if (outcome === 'fails') expect(plain(client)).toBe(true);
          answer.release();
          await until(() => expect(text()).toBe(`${outcome === 'fails' ? 't1:o' : 't1:x'} t2:o`));
          await until(() => expect(plain(client)).toBe(true));
        } finally {
          answer.release();
          settle.release();
        }
      });
    }
  }

  for (const [cacheName, cache] of caches) {
    it(`keepPrevious: a subscription event patches the previous variables' data kept on screen (${cacheName})`, async () => {
      const server = createServer();
      const answer = gate();
      const first = suite.run + 1;
      const second = suite.run + 1000;
      server.hold = ({ variables }) => (variables.limit === second ? answer.promise : undefined);
      let sink: { next(result: ExecutionResult): void } | undefined;
      const events = subscriptionExchange({
        forwardSubscription: () => ({ subscribe: (observer) => ((sink = observer), { unsubscribe: () => {} }) }),
      });
      const client = start(server.client(cache(), events), h(Kept, { key: 'kept', limit: first }));
      const changed: OperationArtifact = {
        kind: 'subscription',
        name: 'KeptChangedSubscription',
        id: 'kept-changed',
        document: 'subscription KeptChangedSubscription { todoChanged { __typename id done } }',
        typenames: ['Todo'],
        entities: { Todo: { keys: ['id'], fields: ['done'] } },
      };
      const iterator = (connect(client).subscription(changed, 'todoChanged') as AsyncIterable<unknown>)[
        Symbol.asyncIterator
      ]();
      try {
        await until(() => expect(text()).toBe('t1:o t2:o'));
        const event = iterator.next();
        view.render(app(client, [h(Kept, { key: 'kept', limit: second })]));
        await until(() => expect(text()).toBe('t1:o t2:o stale'));
        await until(() => expect(sink).toBeDefined());
        sink!.next({ data: { todoChanged: { __typename: 'Todo', id: 't1', done: true } } });
        await event;
        await until(() => expect(text()).toBe('t1:x t2:o stale'));
      } finally {
        answer.release();
        void iterator.return?.();
      }
    });
  }

  // A first load whose request went out before a mutation settled, answered after it
  // (`refetch: false`, so nothing else asks): what shows is never older than the mutation's
  // result. The hook is no view until it commits, so the load itself asks once more.
  describe('a first load answered after a mutation settled', () => {
    const toggled: CompiledDefinition = {
      arity: 0,
      artifact: todosQuery,
      variables: () => [{ limit: 100 }, undefined],
      read: (data) => (data as { todos: Todo[] }).todos,
    };
    function Defined() {
      const todos = startQuery(toggled as unknown as OperationArtifact) as unknown as Todo[];
      const text = show(todos);
      seen.texts.push(text);
      return h('p', null, text);
    }
    function Paged() {
      const feed = startPages<{ todoPages: { edges: { node: Todo }[] } }>(
        feedQuery,
        (after = null) => [{ first: 5, after }, after],
        (data) => data as { todoPages: { edges: { node: Todo }[] } },
        () => null,
      );
      const text = show(feed.pages.flatMap((page) => page.todoPages.edges.map((edge) => edge.node)));
      seen.texts.push(text);
      return h('p', null, text);
    }
    const shapes = [
      ['a query', () => h(Todos, { key: 'view' }), 'TodosQuery'],
      ['a definition', () => h(Defined, { key: 'view' }), 'TodosQuery'],
      ['a feed', () => h(Paged, { key: 'view' }), 'Feed_feedPagesQuery'],
    ] as const;
    for (const [cacheName, cache] of caches) {
      for (const [shape, viewOf, operation] of shapes) {
        it(`${cacheName}: ${shape} never shows data older than the mutation's result`, async () => {
          const server = createServer();
          const answer = gate();
          server.hold = (request) =>
            request.operation === operation &&
            server.requests.filter((sent) => sent.operation === operation).length === 1
              ? answer.promise
              : undefined;
          const client = server.client(cache());
          // The mutation runs from a component that is on screen while the query loads.
          seen.mutate = undefined as unknown as Mutate;
          start(client, h(Mutator, { key: 'mutator' }));
          await until(() => expect(seen.mutate).toBeDefined());
          seen.texts = [];
          view.render(app(client, [viewOf(), h(Mutator, { key: 'mutator' })]));
          await until(() => expect(server.requests.some((request) => request.operation === operation)).toBe(true));
          try {
            await seen.mutate(
              toggleMutation,
              'toggleTodo',
              { id: 't1' },
              { optimistic: { id: 't1', done: true }, refetch: false },
            );
          } finally {
            answer.release();
          }
          await until(() => expect(text()).toContain('t1:x'));
          await until(() => expect(plain(client)).toBe(true));
          await sleep(30);
          expect(text()).toContain('t1:x');
          expect(seen.texts.some((shown) => shown.includes('t1:o'))).toBe(false);
          // Asked once more, once.
          expect(server.requests.filter((request) => request.operation === operation).length).toBe(2);
        });
      }
    }
  });

  // With the rule of what is asked again (see refetch-rule.ts) a mounted query the result
  // patched in full is left alone; a first load sent before the result and answered after it
  // still never shows data older than it, and is asked once more.
  it('document cache: a first load answered after a result that patched another query in full is asked once more', async () => {
    const server = createServer();
    const listed: OperationArtifact = {
      ...todoQuery,
      name: 'ListedQuery',
      id: 'ListedQuery',
      document: todoQuery.document!.replace('TodoQuery', 'ListedQuery'),
      reads: { Todo: ['done'] },
    };
    const loading: OperationArtifact = {
      ...listed,
      name: 'LoadingQuery',
      id: 'LoadingQuery',
      document: todoQuery.document!.replace('TodoQuery', 'LoadingQuery'),
    };
    const texts: string[] = [];
    function Listed() {
      const data = startQuery(listed, { id: 't1' }) as unknown as { todo: Todo };
      return h('p', null, `listed ${show([data.todo])};`);
    }
    function Loading() {
      const data = startQuery(loading, { id: 't1' }) as unknown as { todo: Todo };
      texts.push(show([data.todo]));
      return h('p', null, `loading ${show([data.todo])};`);
    }
    const answer = gate();
    server.hold = (request) =>
      request.operation === 'LoadingQuery' &&
      server.requests.filter((sent) => sent.operation === 'LoadingQuery').length === 1
        ? answer.promise
        : undefined;
    const client = server.client(cacheExchange);
    start(client, h(Listed, { key: 'listed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('listed t1:o;'));
    // A mount's effects run (Preact runs them after the next frame).
    await painted();
    // Its own boundary: the one around Listed would hide it while Loading suspends, and a hidden query is no view.
    view.render(
      app(client, [
        h(Listed, { key: 'listed' }),
        h(Suspense, { key: 'loading', fallback: null }, h(Loading, null)),
        h(Mutator, { key: 'mutator' }),
      ]),
    );
    await until(() => expect(server.requests.some((request) => request.operation === 'LoadingQuery')).toBe(true));
    const toggleListed = { ...toggleMutation, entities: { Todo: { keys: ['id'], fields: ['done'] } } };
    try {
      await seen.mutate(toggleListed, 'toggleTodo', { id: 't1' }, { optimistic: { id: 't1', done: true } });
    } finally {
      answer.release();
    }
    await until(() => expect(text()).toBe('listed t1:x;loading t1:x;'));
    await sleep(60);
    expect(text()).toBe('listed t1:x;loading t1:x;');
    expect(texts).not.toContain('t1:o');
    // The patched query was left alone; the first load was asked once more.
    expect(server.requests.filter((request) => request.operation === 'ListedQuery')).toHaveLength(1);
    expect(server.requests.filter((request) => request.operation === 'LoadingQuery')).toHaveLength(2);
  });
}
