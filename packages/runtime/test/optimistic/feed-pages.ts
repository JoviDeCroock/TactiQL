/**
 * A feed keeping its pages on screen (`keepPrevious`, a refresh): what it shows is the server's pages
 * with the overlays pending now, and one taken back leaves them too. Run by `suite.ts`.
 */
import { Client, cacheExchange } from '@urql/core';
import { describe, expect, it } from 'vitest';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { temporaryId, type OperationArtifact, type Pages } from '../../src/index.ts';
import { overlayCount } from '../../src/optimistic.ts';
import { type Connection, createServer, feedQuery, gate, mutation, setDoneMutation, show } from '../optimistic.ts';
import { until } from '../scenarios.ts';
import type { OptimisticSuite } from './suite.ts';

export function feedPages(suite: OptimisticSuite): void {
  const { view, bindings, h, startPages, startPagesWith, app, seen, Mutator, text } = suite;
  describe('a feed keeping its pages on screen', () => {
    const caches = [
      ['document cache', () => cacheExchange],
      ['Graphcache', () => graphcache()],
    ] as const;
    const strict = (tree: unknown) => (view.StrictMode ? h(view.StrictMode, null, tree) : tree);
    const addTodo: OperationArtifact = {
      ...mutation(
        'AddTodoMutation',
        'mutation AddTodoMutation($text: String!) { addTodo(text: $text) { __typename id done } }',
      ),
      entities: { Todo: { keys: ['id'], fields: ['done'] } },
    };
    const deleteTodo: OperationArtifact = {
      ...mutation('DeleteTodoMutation', 'mutation DeleteTodoMutation($id: ID!) { deleteTodo(id: $id) }'),
      typenames: [],
      entities: { Todo: { keys: ['id'], fields: [] } },
    };
    const ids = (feed: Pages<Connection>) => feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.id));
    const isStale = bindings.isStale as (target: unknown) => boolean;

    let kept: Pages<Connection> | undefined;
    function Kept({ first }: { first: number }) {
      const feed = startPagesWith<Connection>(
        feedQuery,
        (after = null) => [{ first, after }, after],
        (data) => (data as { todoPages: Connection }).todoPages,
        (page) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : null),
        { keepPrevious: true },
      );
      kept = feed;
      return h('p', null, `${ids(feed).join(',')}${isStale(feed) ? ' (stale)' : ''}`);
    }
    const keptApp = (client: Client, first: number) =>
      strict(app(client, [h(Kept, { key: 'kept', first }), h(Mutator, { key: 'mutator' })]));

    // A page function that returns an object holding the list: an insert, a remove from
    // the feed and an optimistic value show in it as in the list itself.
    let wrapped: Pages<{ list: Connection }> | undefined;
    function Wrapped() {
      const feed = startPages<{ list: Connection }>(
        { ...feedQuery, keys: { Todo: ['id'] } },
        (after = null) => [{ first: 2, after }, after],
        (data) => ({ list: (data as { todoPages: Connection }).todoPages }),
        (page) =>
          (page as { list: Connection }).list.pageInfo.hasNextPage
            ? (page as { list: Connection }).list.pageInfo.endCursor
            : null,
      );
      wrapped = feed;
      return h('p', null, show(feed.pages.flatMap((page) => page.list.edges.map((edge) => edge.node))));
    }
    for (const [cacheName, exchange] of caches) {
      it(`${cacheName}: an insert, a remove and an optimistic value show in a feed whose pages are { list }`, async () => {
        const server = createServer();
        const answers = gate();
        server.hold = ({ operation }) => (operation.endsWith('Mutation') ? answers.promise : undefined);
        const client = server.client(exchange());
        const setDone: OperationArtifact = {
          ...setDoneMutation,
          entities: { Todo: { keys: ['id'], fields: ['done'] } },
        };
        const id = temporaryId();
        const calls: Promise<unknown>[] = [];
        try {
          view.render(strict(app(client, [h(Wrapped, { key: 'wrapped' }), h(Mutator, { key: 'mutator' })])));
          await until(() => expect(text()).toBe('t1:o t2:o'));
          calls.push(
            seen.mutate(
              addTodo,
              'addTodo',
              { text: 'new' },
              {
                insert: {
                  into: { feed: wrapped, type: 'Todo', edge: 'TodoEdge' },
                  value: { __typename: 'Todo', id, done: false },
                },
                refetch: false,
              },
            ),
          );
          calls.push(
            seen.mutate(
              deleteTodo,
              'deleteTodo',
              { id: 't2' },
              {
                remove: {
                  from: { feed: wrapped, type: 'Todo', edge: 'TodoEdge' },
                  value: { __typename: 'Todo', id: 't2' },
                },
                refetch: false,
              },
            ),
          );
          calls.push(
            seen.mutate(
              setDone,
              'setDone',
              { id: 't1', done: true },
              { optimistic: { id: 't1', done: true }, refetch: false },
            ),
          );
          await until(() => expect(text()).toBe(`${id}:o t1:x`));
          answers.release();
          await Promise.all(calls);
          await until(() => expect(text()).toBe('t6:o t1:x'));
        } finally {
          answers.release();
          await Promise.allSettled(calls);
        }
      });
    }

    for (const [cacheName, exchange] of caches) {
      for (const outcome of ['fails', 'succeeds'] as const) {
        it(`${cacheName}: an insert that ${outcome} while new arguments load shows in the kept pages as it is now`, async () => {
          const server = createServer();
          const answer = gate();
          const next = gate();
          server.hold = ({ operation, variables }) =>
            operation === 'AddTodoMutation' ? answer.promise : variables.first === 2 ? next.promise : undefined;
          server.fail = ({ operation }) => outcome === 'fails' && operation === 'AddTodoMutation';
          const client = server.client(exchange());
          const id = temporaryId();
          try {
            view.render(keptApp(client, 1));
            await until(() => expect(text()).toBe('t1'));
            const added = seen
              .mutate(
                addTodo,
                'addTodo',
                { text: 'new' },
                {
                  insert: {
                    into: { feed: kept, type: 'Todo', edge: 'TodoEdge' },
                    value: { __typename: 'Todo', id, done: false },
                  },
                },
              )
              .then(
                () => 'resolved',
                () => 'rejected',
              );
            await until(() => expect(text()).toBe(`${id},t1`));
            view.render(keptApp(client, 2));
            await until(() => expect(text()).toBe(`${id},t1 (stale)`));
            answer.release();
            expect(await added).toBe(outcome === 'fails' ? 'rejected' : 'resolved');
            // Failed: gone from the kept pages. Confirmed: the server's object in its place.
            await until(() => expect(text()).toBe(outcome === 'fails' ? 't1 (stale)' : 't6,t1 (stale)'));
            if (outcome === 'fails') expect(overlayCount(client)).toBe(0);
            // Graphcache reads a query answered after a mutation that was in flight when the
            // query was sent as null data: that answer is asked again once the mutation settled.
            next.release();
            await until(() => expect(text()).toBe(outcome === 'fails' ? 't1,t2' : 't6,t1'));
          } finally {
            answer.release();
            next.release();
          }
        });
      }

      it(`${cacheName}: a remove that fails while new arguments load is taken back in the kept pages`, async () => {
        const server = createServer();
        const answer = gate();
        const next = gate();
        server.hold = ({ operation, variables }) =>
          operation === 'DeleteTodoMutation' ? answer.promise : variables.first === 3 ? next.promise : undefined;
        server.fail = ({ operation }) => operation === 'DeleteTodoMutation';
        const client = server.client(exchange());
        try {
          view.render(keptApp(client, 2));
          await until(() => expect(text()).toBe('t1,t2'));
          const removed = seen
            .mutate(deleteTodo, 'deleteTodo', { id: 't1' }, { remove: { __typename: 'Todo', id: 't1' } })
            .then(
              () => 'resolved',
              () => 'rejected',
            );
          await until(() => expect(text()).toBe('t2'));
          view.render(keptApp(client, 3));
          await until(() => expect(text()).toBe('t2 (stale)'));
          answer.release();
          expect(await removed).toBe('rejected');
          await until(() => expect(text()).toBe('t1,t2 (stale)'));
          expect(overlayCount(client)).toBe(0);
          next.release();
          await until(() => expect(text()).toBe('t1,t2,t3'));
        } finally {
          answer.release();
          next.release();
        }
      });
    }
  });

  // Graphcache (9.0.3) answers a query whose request went out while a mutation returning
  // an object ran, and came back after it, with null data when it had the same field with
  // other arguments: such an answer is asked again once no mutation runs, and shows meanwhile
  // as loading, not as a failure. `refetch: false`: only that request brings the data.
  // docs/guide/mutations.md: a nested object written where a query has `null` shows there when it
  // has every field that query selects on it. Here the null is below an interface or union, where
  // the query's shapes go on by member: an item of a list of a union (a feed of mixed items,
  // `mentions|Team.lead`) and a link to a union (`todo.related|Team.lead`). The artifacts carry
  // what the compiler writes for these documents (`open`, `reads`, `nullable`).
}
