/**
 * `<Later>` behind Graphcache, whose read of its cache that lacks a part is still coming, which makes
 * urql hold the key: the fallback shows, a retry lets urql go of the key first, and a reader that mounts
 * what the cache lacks a part of asks once. Run by `suite.ts`.
 */
import { composeExchanges } from '@urql/core';
import { describe, expect, it } from 'vitest';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { afterCacheExchange, toDocument } from '../../src/index.ts';
import { requestLog } from '../../src/testing.ts';
import { createDeferServer, gate } from '../incremental.ts';
import { todoFeed, todoPage } from '../later.ts';
import { until } from '../scenarios.ts';
import type { LaterSuite } from './suite.ts';

export function graphcacheParts(suite: LaterSuite): void {
  const {
    view,
    bindings,
    h,
    renders,
    reset,
    page,
    click,
    Todos,
    feedPage,
    cutBetweenParts,
    refetchAfterFailedPart,
    failedRefresh,
  } = suite;
  /**
   * Graphcache (9.0.3, with afterCacheExchange() after it, as the guide builds it) hands a read of
   * its cache that lacks a deferred part out as still coming (`hasNext`), also once nothing of it
   * is on its way, and urql's client (6.0.4) then holds the key: it forwards no other ask of it,
   * Graphcache's own included. tactiql knows when the response ended: the boundary shows its
   * fallback, its retry lets urql go of the key first (see `letGo` in ledger.ts), and a reader
   * that mounts what the cache lacks a part of, with no response of it ended, asks once (`stale`,
   * `parts`). Each case below waits for events only: another reader's read of the cache is the
   * one that makes urql hold the key.
   */
  describe('Graphcache', () => {
    const clientOf = (server: ReturnType<typeof createDeferServer>) =>
      server.client(composeExchanges([graphcache(), afterCacheExchange()]));

    failedRefresh(clientOf);
    refetchAfterFailedPart(clientOf);
    cutBetweenParts(clientOf);

    it.each(['nothing', "a row's part failed", 'the stream was cut before the parts'] as const)(
      'another query writes the list in another order: the page follows each write (%s; QA11 #6)',
      async (what) => {
        reset();
        const server = createDeferServer();
        server.failComments = (request, todo) => what === "a row's part failed" && request === 0 && todo === 't1';
        server.cutAfter = (request) =>
          what === 'the stream was cut before the parts' && request === 0 ? 1 : undefined;
        const client = clientOf(server);
        view.render(
          h(
            bindings.Provider,
            { value: client },
            h(
              bindings.QueryBoundary,
              { pending: h('p', null, 'loading list'), fallback: (error: Error) => `list failed: ${error.message}` },
              h(Todos, null),
            ),
          ),
        );
        const shows = {
          nothing: 'first:hello;second:hiyo;',
          "a row's part failed":
            'first:failed: TodosPageQuery failed at todos.0.comments: the comments of t1 failed;second:hiyo;',
          'the stream was cut before the parts':
            'first:failed: the part Todos_Row_Comments did not arrive;second:failed: the part Todos_Row_Comments did not arrive;',
        }[what];
        await until(() => expect(view.text()).toBe(shows));
        // Graphcache asks the page's query again after each write; urql held its key (its read says `hasNext`, lacking t1's part) and dropped every other ask.
        for (const top of ['second', 'first', 'second']) {
          server.todos.reverse();
          await client
            .query('query Order { todos { __typename id } }', {}, { requestPolicy: 'network-only' })
            .toPromise();
          await until(() => expect(view.text().startsWith(`${top}:`)).toBe(true));
        }
      },
    );

    it("a <Later> showing a part's failure, then the Provider's client changes: the other client's data and part show; back, the first client's failure (QA11 #13)", async () => {
      reset();
      const serverA = createDeferServer();
      serverA.failComments = () => true;
      const serverB = createDeferServer();
      serverB.todos[0]!.text = 'firstB';
      serverB.todos[0]!.comments = [{ id: 'c1', body: 'helloB' }];
      const [clientA, clientB] = [clientOf(serverA), clientOf(serverB)];
      view.render(page(clientA));
      await until(() =>
        expect(view.text()).toBe(
          'first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed',
        ),
      );
      view.render(page(clientB));
      await until(() => expect(view.text()).toBe('firstB;viewer me;helloB'));
      // Back: the first client's failure is its own (its cache holds it, or it asks again and fails again).
      view.render(page(clientA));
      await until(() =>
        expect(view.text()).toBe(
          'first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed',
        ),
      );
    });

    it('a first load shows its first part, then the part: one request (memoized siblings render again: Graphcache builds each result anew)', async () => {
      reset();
      const server = createDeferServer();
      const comments = gate();
      server.hold = () => comments.promise;
      const client = clientOf(server);
      const log = requestLog(client);
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
      comments.release();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(server.requests).toHaveLength(1);
      expect(renders.sibling).toBe(2);
      expect(log.parts).toEqual([
        'query TodoPageQuery: first part',
        'query TodoPageQuery: TodoPage_Comments at todo',
        'query TodoPageQuery: complete',
      ]);
      log.stop();
    });

    /** Another reader of the page's query: Graphcache reads it from its cache, lacking the part, as still coming. */
    const reader = (client: any) =>
      new Promise<() => void>((resolve) => {
        const subscription = client
          .query(toDocument(todoPage), { id: 't1' })
          .subscribe((result: { hasNext?: boolean; operation: { context: { meta?: { cacheOutcome?: string } } } }) => {
            if (result.operation.context.meta?.cacheOutcome === 'partial')
              queueMicrotask(() => resolve(() => subscription.unsubscribe()));
          });
      });

    it.each([false, true])(
      'a part that failed: the fallback with its error; retry sends one request, which shows the part (another reader read the cache meanwhile: %s)',
      async (readMeanwhile) => {
        reset();
        const server = createDeferServer();
        server.failComments = (request) => request === 0;
        const again = gate();
        server.hold = (request) => (request === 1 ? again.promise : undefined);
        const client = clientOf(server);
        const log = requestLog(client);
        view.render(page(client));
        await until(() =>
          expect(view.text()).toBe(
            'first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed',
          ),
        );
        // Graphcache hands a read of its cache out as still coming (`hasNext`), and urql then holds the query's key.
        const stop = readMeanwhile ? await reader(client) : undefined;
        expect(server.requests).toHaveLength(1);
        click();
        await until(() => expect(server.requests).toHaveLength(2));
        expect(view.text()).toBe('first;viewer me;Loading comments…');
        again.release();
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(server.requests).toHaveLength(2);
        expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (refetch: retry)']);
        stop?.();
        log.stop();
      },
    );

    it.each([false, true])(
      'a stream cut before the part: the fallback says it did not arrive; retry sends one request, which shows the part (another reader read the cache meanwhile: %s)',
      async (readMeanwhile) => {
        reset();
        const server = createDeferServer();
        server.cutAfter = (request) => (request === 0 ? 1 : undefined);
        const client = clientOf(server);
        const log = requestLog(client);
        view.render(page(client));
        await until(() =>
          expect(view.text()).toBe('first;viewer me;failed: the part TodoPage_Comments did not arrive'),
        );
        const stop = readMeanwhile ? await reader(client) : undefined;
        expect(server.requests).toHaveLength(1);
        click();
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(server.requests).toHaveLength(2);
        expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (refetch: retry)']);
        stop?.();
        log.stop();
      },
    );

    it('a page left midway: the request is torn down; mounted again, it shows what Graphcache has (the first part, pending), never the Suspense fallback, and asks once (stale: parts), which shows the part', async () => {
      reset();
      const server = createDeferServer();
      const first = gate();
      const second = gate();
      server.hold = (request) => (request === 0 ? first.promise : second.promise);
      const client = clientOf(server);
      const log = requestLog(client);
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
      view.render(h('p', null, 'away'));
      await until(() => expect(server.aborted).toEqual([0]));
      const loading = renders.loading;
      view.render(page(client));
      await until(() => expect(server.requests).toHaveLength(2));
      // What Graphcache has of it shows, the part pending, while it asks: never the Suspense fallback.
      expect(view.text()).toBe('first;viewer me;Loading comments…');
      await until(() => expect(server.payloads[1]).toHaveLength(1));
      expect(view.text()).toBe('first;viewer me;Loading comments…');
      second.release();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(renders.loading).toBe(loading);
      expect(server.requests).toHaveLength(2);
      expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (stale: parts)']);
      first.release();
      log.stop();
    });

    it('what other queries wrote lacks the part: mounting asks once (stale: parts), which shows it', async () => {
      reset();
      const server = createDeferServer();
      const client = clientOf(server);
      await client
        .query('query Warm($id: ID!) { viewer { __typename id name } todo(id: $id) { __typename id text } }', {
          id: 't1',
        })
        .toPromise();
      const log = requestLog(client);
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(server.requests.map((request) => request.operation)).toEqual(['Warm', 'TodoPageQuery']);
      expect(log.sent).toEqual(['query TodoPageQuery (stale: parts)']);
      log.stop();
    });

    it("a feed's row whose part failed: its fallback; retry sends one request for the page, which shows the part (another reader read the cache meanwhile)", async () => {
      reset();
      const server = createDeferServer();
      server.failComments = (request) => request === 0;
      const client = clientOf(server);
      const log = requestLog(client);
      view.render(feedPage(client));
      await until(() =>
        expect(view.text()).toBe(
          'first:failed: TodoFeed_todoListPagesQuery failed at todoList.0.comments: the comments of t1 failed;+',
        ),
      );
      const stop = await new Promise<() => void>((resolve) => {
        const subscription = client
          .query(toDocument(todoFeed), { offset: 0, limit: 1 })
          .subscribe((result: { operation: { context: { meta?: { cacheOutcome?: string } } } }) => {
            if (result.operation.context.meta?.cacheOutcome === 'partial')
              queueMicrotask(() => resolve(() => subscription.unsubscribe()));
          });
      });
      click();
      await until(() => expect(view.text()).toBe('first:hello;+'));
      expect(server.requests).toHaveLength(2);
      expect(log.sent).toEqual([
        'page TodoFeed_todoListPagesQuery (mount)',
        'page TodoFeed_todoListPagesQuery (refetch: retry)',
      ]);
      stop();
      log.stop();
    });

    it('a part that failed, then the page left and mounted again: the fallback again, nothing sent; retry sends one request', async () => {
      reset();
      const server = createDeferServer();
      server.failComments = (request) => request === 0;
      const client = clientOf(server);
      const log = requestLog(client);
      view.render(page(client));
      await until(() =>
        expect(view.text()).toBe(
          'first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed',
        ),
      );
      view.render(h('p', null, 'away'));
      await until(() => expect(view.text()).toBe('away'));
      view.render(page(client));
      await until(() =>
        expect(view.text()).toBe(
          'first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed',
        ),
      );
      expect(server.requests).toHaveLength(1);
      click();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(server.requests).toHaveLength(2);
      expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (refetch: retry)']);
      log.stop();
    });

    // Graphcache reads a response whose part failed as still coming (`hasNext`) once the reader
    // mounts again: its own ask of the part it lacks is dropped (the fallback shows, nothing sent),
    // and the app's refetch() is one request that settles.
    const remounted = async () => {
      reset();
      const server = createDeferServer();
      server.failComments = (request) => request === 0;
      const client = clientOf(server);
      const log = requestLog(client);
      view.render(page(client));
      await until(() =>
        expect(view.text()).toBe(
          'first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed',
        ),
      );
      view.render(h('p', null, 'away'));
      await until(() => expect(view.text()).toBe('away'));
      view.render(page(client));
      await until(() =>
        expect(view.text()).toBe(
          'first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed',
        ),
      );
      expect(server.requests).toHaveLength(1);
      let settled = 'waiting';
      void suite.shown.refetch!().then(
        () => (settled = 'resolved'),
        (error: Error) => (settled = `rejected: ${error.message}`),
      );
      await until(() =>
        expect({ settled, requests: server.requests.length }).toEqual({ settled: 'resolved', requests: 2 }),
      );
      expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (refetch)']);
      log.stop();
    };

    it(
      'a part that failed, then the page left and mounted again: nothing sent; refetch() sends one request and settles',
      remounted,
    );

    it('a part that failed, then the page left and mounted again: refetch() shows the part it brings', async () => {
      await remounted();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
    });
  });
}
