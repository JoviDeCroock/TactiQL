/**
 * A part's retry asked alone, by its object's key: the query is not asked again, a retry that fails
 * again, an answer after its reader left, a retry during a `refetch()`, and two parts retried at once.
 * Run by `suite.ts`.
 */
import { cacheExchange, fetchExchange } from '@urql/core';
import { describe, expect, it } from 'vitest';
import { connect } from '../../src/client.ts';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { requestLog } from '../../src/testing.ts';
import { createDeferServer, gate } from '../incremental.ts';
import { todoPageAlone, twoPartsAlone } from '../later.ts';
import { until } from '../scenarios.ts';
import type { LaterSuite } from './suite.ts';

export function retryAlone(suite: LaterSuite): void {
  const { view, bindings, h, reset, Comments, page, click } = suite;
  /**
   * A `<Later>`'s retry of a part whose object can be asked by its key (the compiler gives the part a
   * `retry`): the part alone, by `todo(id:)`, and its answer given to the query (see parts.ts
   * `askPart`). On a client of `connect()`, whose exchanges can give a query a result; an app's own
   * urql client asks the whole query again (above).
   */
  describe("a part's retry asked alone", () => {
    type Cached = 'document cache' | 'Graphcache' | 'no cache';
    const connected = (server: ReturnType<typeof createDeferServer>, cache: Cached) =>
      connect({
        url: 'http://localhost/graphql',
        fetch: server.fetch,
        preferGetMethod: false,
        exchanges:
          cache === 'document cache'
            ? [cacheExchange, fetchExchange]
            : cache === 'Graphcache'
              ? [graphcache(), fetchExchange]
              : [fetchExchange],
      }).client;
    const failed = 'first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed';
    /** The retry's entry in the log has its answer. */
    const answered = (log: ReturnType<typeof requestLog>, count = 1) =>
      until(() =>
        expect(log.filter((entry) => entry.reason === 'part' && entry.outcome !== undefined)).toHaveLength(count),
      );

    it.each<Cached>(['document cache', 'Graphcache'])(
      'asks the part alone, by its key, and shows it; the query is not asked again (%s)',
      async (cache) => {
        reset();
        const server = createDeferServer();
        server.failComments = (request) => request === 0;
        const again = gate();
        server.hold = (request) => (request === 1 ? again.promise : undefined);
        const client = connected(server, cache);
        const log = requestLog(client);
        view.render(page(client, 't1', { artifact: todoPageAlone }));
        await until(() => expect(view.text()).toBe(failed));
        click();
        await until(() => expect(server.requests).toHaveLength(2));
        expect(server.requests[1]).toEqual({ operation: 'TodoPage_Comments_retry', variables: { key_id: 't1' } });
        // Pending until its answer is in; the rest stays.
        expect(view.text()).toBe('first;viewer me;Loading comments…');
        again.release();
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(log.sent).toEqual([
          'query TodoPageQuery (mount)',
          'query TodoPage_Comments_retry (part: TodoPage_Comments)',
        ]);
        // The query's result holds the part now: mounted again, the page shows it from the cache.
        view.unmount();
        view.render(page(client, 't1', { artifact: todoPageAlone }));
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(server.requests).toHaveLength(2);
        log.stop();
      },
    );

    it('a client without a cache lets go of the query once answered: nothing would hear the part, so the query is asked again', async () => {
      reset();
      const server = createDeferServer();
      server.failComments = (request) => request === 0;
      const client = connected(server, 'no cache');
      const log = requestLog(client);
      view.render(page(client, 't1', { artifact: todoPageAlone }));
      await until(() => expect(view.text()).toBe(failed));
      click();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (refetch: retry)']);
      log.stop();
    });

    it.each<Cached>(['document cache', 'Graphcache'])(
      'a retry that fails again: the fallback shows its error, one request each time; the next retry shows the part (%s)',
      async (cache) => {
        reset();
        const server = createDeferServer();
        server.failComments = (request) => request <= 1;
        server.commentsFailure = (request, todo) => `the comments of ${todo} failed (${request})`;
        const client = connected(server, cache);
        const log = requestLog(client);
        view.render(page(client, 't1', { artifact: todoPageAlone }));
        await until(() =>
          expect(view.text()).toBe(
            'first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed (0)',
          ),
        );
        click();
        await until(() =>
          expect(view.text()).toBe(
            'first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed (1)',
          ),
        );
        expect(server.requests).toHaveLength(2);
        click();
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(log.sent).toEqual([
          'query TodoPageQuery (mount)',
          'query TodoPage_Comments_retry (part: TodoPage_Comments)',
          'query TodoPage_Comments_retry (part: TodoPage_Comments)',
        ]);
        log.stop();
      },
    );

    it.each<Cached>(['document cache', 'Graphcache'])(
      'answered after its reader left: the query keeps the part, and a page mounted again shows it asking nothing (%s)',
      async (cache) => {
        reset();
        const server = createDeferServer();
        server.failComments = (request) => request === 0;
        const again = gate();
        server.hold = (request) => (request === 1 ? again.promise : undefined);
        const client = connected(server, cache);
        const log = requestLog(client);
        view.render(page(client, 't1', { artifact: todoPageAlone }));
        await until(() => expect(view.text()).toBe(failed));
        click();
        await until(() => expect(server.requests).toHaveLength(2));
        view.unmount();
        again.release();
        await answered(log);
        view.render(page(client, 't1', { artifact: todoPageAlone }));
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(server.requests).toHaveLength(2);
        log.stop();
      },
    );

    it.each(['the retry first', 'the refetch first'] as const)(
      "during a refetch(): given once the query's response ended, to its last result (%s)",
      async (order) => {
        reset();
        const server = createDeferServer();
        server.failComments = (request) => request === 0;
        const retried = gate();
        const refetched = gate();
        server.hold = (request) => (request === 1 ? retried.promise : request === 2 ? refetched.promise : undefined);
        const client = connected(server, 'document cache');
        const log = requestLog(client);
        view.render(page(client, 't1', { artifact: todoPageAlone }));
        await until(() => expect(view.text()).toBe(failed));
        click();
        await until(() => expect(server.requests).toHaveLength(2));
        const refetch = suite.shown.refetch!();
        await until(() => expect(server.requests).toHaveLength(3));
        if (order === 'the retry first') {
          retried.release();
          await answered(log);
          // The refetch's response is still coming: the part waits for it.
          expect(view.text()).toBe('first;viewer me;Loading comments…');
          refetched.release();
        } else {
          refetched.release();
          await refetch;
          retried.release();
        }
        await refetch;
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(log.sent).toEqual([
          'query TodoPageQuery (mount)',
          'query TodoPage_Comments_retry (part: TodoPage_Comments)',
          'query TodoPageQuery (refetch)',
        ]);
        log.stop();
      },
    );

    it('two parts that failed, both retried at once: one request each, each part shows with its answer', async () => {
      reset();
      const server = createDeferServer();
      server.failComments = (request) => request === 0;
      server.failNote = (request) => request === 0;
      const comments = gate();
      server.hold = (request) => (request === 1 ? comments.promise : undefined);
      const client = connected(server, 'document cache');
      const log = requestLog(client);
      const Note = ({ todo }: { todo: { note: string | null } }) => h('i', null, `note ${todo.note};`);
      function TwoAlone({ id }: { id: string }) {
        const todo = bindings.startQuery(twoPartsAlone, { id }).todo;
        const retrying = (error: Error, retry: () => void) =>
          h('button', { onClick: retry }, `failed: ${error.message};`);
        return h(
          'article',
          null,
          `${todo.text};`,
          h(
            bindings.Later,
            {
              pending: 'comments…;',
              fallback: retrying,
              $parts: [
                {
                  label: 'Two_Comments',
                  of: todo,
                  has: [
                    ['comments', '*', 'body'],
                    ['comments', '*', 'id'],
                  ],
                },
              ],
            },
            h(Comments, { todo }),
          ),
          h(
            bindings.Later,
            { pending: 'note…;', fallback: retrying, $parts: [{ label: 'Two_Note', of: todo, has: [['note']] }] },
            h(Note, { todo }),
          ),
        );
      }
      view.render(
        h(
          bindings.Provider,
          { value: client },
          h(
            bindings.QueryBoundary,
            { pending: 'loading', fallback: (error: Error) => `page failed: ${error.message}` },
            h(TwoAlone, { id: 't1' }),
          ),
        ),
      );
      await until(() =>
        expect(view.text()).toBe(
          'first;failed: TwoPartsQuery failed at todo.comments: the comments of t1 failed;failed: TwoPartsQuery failed at todo.note: the note of t1 failed;',
        ),
      );
      // The comments' retry is on its way when the note's is asked.
      click();
      await until(() =>
        expect(view.text()).toBe('first;comments…;failed: TwoPartsQuery failed at todo.note: the note of t1 failed;'),
      );
      click();
      await until(() => expect(view.text()).toBe('first;comments…;note n1;'));
      comments.release();
      await until(() => expect(view.text()).toBe('first;hellonote n1;'));
      expect(log.sent).toEqual([
        'query TwoPartsQuery (mount)',
        'query Two_Comments_retry (part: Two_Comments)',
        'query Two_Note_retry (part: Two_Note)',
      ]);
      log.stop();
    });
  });
}
