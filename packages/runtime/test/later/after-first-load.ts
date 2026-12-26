/**
 * Behind one cache (the document cache or none): after the first load (a refetch, a poll, a retry),
 * partial data, a part in a feed's rows, and mutations and values no query handed out. Run by
 * `suite.ts`, once for each cache.
 */
import { Client, cacheExchange, composeExchanges, fetchExchange, subscriptionExchange } from '@urql/core';
import { describe, expect, it } from 'vitest';
import { afterCacheExchange, type OperationArtifact, toDocument } from '../../src/index.ts';
import { requestLog } from '../../src/testing.ts';
import { createDeferServer, gate, type Format } from '../incremental.ts';
import { CACHES, notePage, task, todoPage } from '../later.ts';
import { until } from '../scenarios.ts';
import type { LaterSuite } from './suite.ts';

/** `mutation.renameTodo({ id, text }, { optimistic })`, selecting the part's field too. */
const renameTodo: OperationArtifact = {
  kind: 'mutation',
  name: 'RenameTodoMutation',
  id: 'RenameTodoMutation',
  document:
    'mutation RenameTodoMutation($id: ID!, $text: String!) { renameTodo(id: $id, text: $text) { __typename id text comments(first: 20) { __typename body id } } }',
  typenames: ['Todo'],
  optimistic: { keys: { Todo: ['id'] } },
};

export function afterFirstLoad(
  suite: LaterSuite,
  cache: (typeof CACHES)[number],
  clientOf: (server: ReturnType<typeof createDeferServer>) => Client,
  documentCache: boolean,
): void {
  const {
    view,
    bindings,
    h,
    renders,
    shownTexts,
    reset,
    Pending,
    Comments,
    TodoPage,
    page,
    click,
    feedPage,
    cutBetweenParts,
    refetchAfterFailedPart,
    failedRefresh,
  } = suite;
  describe('after the first load', () => {
    failedRefresh(clientOf);
    refetchAfterFailedPart(clientOf);
    cutBetweenParts(clientOf);

    it('a poll shows what it brings once complete: the comments on screen stay, no pending', async () => {
      reset();
      const server = createDeferServer();
      const polled = gate();
      server.hold = (request) => (request === 1 ? polled.promise : undefined);
      view.render(page(clientOf(server), 't1', { query: { pollInterval: 30 } }));
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      const pending = renders.pending;
      server.todos[0]!.text = 'renamed';
      server.todos[0]!.comments = [{ id: 'c9', body: 'new' }];
      // The poll's first payload is in (its text): nothing of it shows.
      await until(() => expect(server.payloads[1]).toHaveLength(1));
      expect(view.text()).toBe('first;viewer me;hello');
      polled.release();
      await until(() => expect(view.text()).toBe('renamed;viewer me;new'));
      expect(shownTexts).not.toContain('renamed (no comments yet)');
      expect(renders.pending).toBe(pending);
    });

    it("keepPrevious with new variables: the previous todo stays until the new one's response is complete, no pending", async () => {
      reset();
      const server = createDeferServer();
      const second = gate();
      server.hold = (request) => (request === 1 ? second.promise : undefined);
      const client = clientOf(server);
      view.render(page(client, 't1', { query: { keepPrevious: true } }));
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      const pending = renders.pending;
      view.render(page(client, 't2', { query: { keepPrevious: true } }));
      // The new todo's first payload is in (its text): the previous todo stays.
      await until(() => expect(server.payloads[1]).toHaveLength(1));
      expect(view.text()).toBe('first;viewer me;hello');
      second.release();
      await until(() => expect(view.text()).toBe('second;viewer me;hiyo'));
      expect(shownTexts).not.toContain('second (no comments yet)');
      expect(renders.pending).toBe(pending);
      expect(server.requests).toHaveLength(2);
    });
    it('unmounted mid-stream: the request is torn down with its last reader; mounted again, it shows what the document cache kept of it (the first part, pending) and asks once (stale: parts), never the Suspense fallback; without a cache nothing is kept, the fallback shows (mount)', async () => {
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
      await until(() => expect(view.text()).toBe('away'));
      await until(() => expect(server.aborted).toEqual([0]));
      const loading = renders.loading;
      view.render(page(client));
      await until(() => expect(server.requests).toHaveLength(2));
      // Without a cache nothing was kept: the Suspense fallback shows until the new first part (counted below).
      if (documentCache) expect(view.text()).toBe('first;viewer me;Loading comments…');
      // The new response's first part replaces the kept one: still pending, no fallback between.
      await until(() => expect(server.payloads[1]).toHaveLength(1));
      await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
      second.release();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      if (documentCache) expect(renders.loading).toBe(loading);
      else expect(renders.loading).toBeGreaterThan(loading);
      // The first request is `network`: its first part answered it.
      expect(log.sent).toEqual([
        'query TodoPageQuery (mount)',
        documentCache ? 'query TodoPageQuery (stale: parts)' : 'query TodoPageQuery (mount)',
      ]);
      first.release();
      log.stop();
    });

    it.runIf(documentCache)(
      'a response in parts that answers a request sent before the answer on screen is dropped, every payload of it: nothing shows, the cache keeps the newer answer, mounting again sends nothing (QA11 #3)',
      async () => {
        reset();
        const server = createDeferServer();
        const refetched = gate();
        // The refetch's response, computed when asked (text "first"), arrives after the newer answer.
        server.late = (request) => (request === 1 ? refetched.promise : undefined);
        const client = server.client(composeExchanges([cacheExchange, afterCacheExchange()]));
        const log = requestLog(client);
        view.render(page(client));
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        const refetch = suite.shown.refetch!().catch(() => {});
        await until(() => expect(server.requests).toHaveLength(2));
        // The mutation, and the query asked again after it: the newer answer.
        await suite.shown.mutate!(renameTodo, 'renameTodo', { id: 't1', text: 'renamed' }, { refetch: ['Todo'] });
        await until(() =>
          expect(server.requests.map((request) => request.operation)).toEqual([
            'TodoPageQuery',
            'TodoPageQuery',
            'RenameTodoMutation',
            'TodoPageQuery',
          ]),
        );
        // Its answer is in the cache, complete (the log has no line of its own for that request: QA11 #14).
        const cachedText = () => {
          const cached = client.readQuery(toDocument(todoPage), { id: 't1' }, { requestPolicy: 'cache-only' });
          return [(cached?.data as { todo: { text: string } } | undefined)?.todo.text, !!cached?.hasNext];
        };
        await until(() => expect(cachedText()).toEqual(['renamed', false]));
        await until(() => expect(view.text()).toBe('renamed;viewer me;hello'));
        const rendered = shownTexts.length;
        refetched.release();
        await refetch;
        // Dropped from its first payload on (the log says so then), until its last: the last response in flight.
        await until(() =>
          expect(log.lines.filter((line) => line.endsWith('[superseded]'))).toEqual([
            'query TodoPageQuery (refetch) [superseded]',
          ]),
        );
        await until(() => expect(log.parts.at(-1)).toBe('query TodoPageQuery: complete'));
        expect(cachedText()).toEqual(['renamed', false]);
        expect(shownTexts.slice(rendered).filter((text) => text.startsWith('first'))).toEqual([]);
        // Left and mounted again: the cache's answer, nothing sent (Preact had waited for parts of a response that ended).
        const sent = server.requests.length;
        view.render(h('p', null, 'away'));
        await until(() => expect(view.text()).toBe('away'));
        view.render(page(client));
        await until(() => expect(view.text()).toBe('renamed;viewer me;hello'));
        expect(server.requests).toHaveLength(sent);
        log.stop();
      },
    );

    it.runIf(documentCache)(
      'the document cache keeps the first payload of a response another reader tore down: mounting asks once (stale, parts), never shows it as an answer',
      async () => {
        reset();
        const server = createDeferServer();
        const first = gate();
        server.hold = (request) => (request === 0 ? first.promise : undefined);
        const client = clientOf(server);
        // An app's own reader of the same query lets go after the first payload: urql tears the request down.
        await new Promise<void>((resolve) => {
          const subscription = client.query(toDocument(todoPage), { id: 't1' }).subscribe((result) => {
            if (!result.data) return;
            queueMicrotask(() => subscription.unsubscribe());
            resolve();
          });
        });
        await until(() => expect(server.aborted).toEqual([0]));
        const log = requestLog(client);
        view.render(page(client));
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(server.requests).toHaveLength(2);
        expect(log.sent).toEqual(['query TodoPageQuery (stale: parts)']);
        log.stop();
      },
    );

    it('a refetch shows what it brings once its response is complete: the comments on screen stay, no pending', async () => {
      reset();
      const server = createDeferServer();
      const refetched = gate();
      server.hold = (request) => (request === 1 ? refetched.promise : undefined);
      view.render(page(clientOf(server)));
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      // The first load may have shown its pending (its first payload rendered before the comments came).
      const pending = renders.pending;
      server.todos[0]!.text = 'renamed';
      server.todos[0]!.comments = [{ id: 'c9', body: 'new' }];
      const done = suite.shown.refetch!();
      await until(() => expect(server.requests).toHaveLength(2));
      // The first part of the refetch is in (its text): nothing of it shows.
      await until(() => expect(server.payloads[1]).toHaveLength(1));
      expect(view.text()).toBe('first;viewer me;hello');
      refetched.release();
      await done;
      await until(() => expect(view.text()).toBe('renamed;viewer me;new'));
      // Its first payload came before the rest (the stream is in order): never rendered.
      expect(shownTexts).not.toContain('renamed (no comments yet)');
      expect(renders.pending).toBe(pending);
    });
  });

  describe('partial data', () => {
    function NotePage({ id, partial }: { id: string; partial: boolean }) {
      const data = bindings.startQuery(notePage, { id }, { partial });
      const todo = data.todo;
      return h(
        'article',
        null,
        h('h1', null, `${todo.text};`),
        h(
          bindings.Later,
          {
            pending: h('p', null, 'Loading note…'),
            fallback: (error: Error) => h('p', null, `failed: ${error.message}`),
            $parts: [{ label: 'NotePage_Note', of: todo, has: [['note']] }],
          },
          h(function Note() {
            return h(
              'p',
              null,
              `note ${todo.note}; errors ${bindings
                .errorsOf(data)
                .map((error: { message: string; path?: unknown[] }) => `${error.message} at ${error.path?.join('.')}`)
                .join(', ')}`,
            );
          }, null),
        ),
      );
    }
    const notes = (client: unknown, partial: boolean) =>
      h(
        bindings.Provider,
        { value: client },
        h(
          bindings.QueryBoundary,
          { pending: h('p', null, 'loading page'), fallback: (error: Error) => `page failed: ${error.message}` },
          h(NotePage, { id: 't1', partial }),
        ),
      );

    it.each(['incremental', 'legacy', 'event-stream'] as Format[])(
      'a nullable field of a part that failed: its <Later> shows the fallback; with partial: true, the field is null and errorsOf lists it (%s)',
      async (format) => {
        const server = createDeferServer({ format });
        server.failNote = () => true;
        view.render(notes(clientOf(server), false));
        await until(() =>
          expect(view.text()).toBe('first;failed: NotePageQuery failed at todo.note: the note of t1 failed'),
        );
        view.unmount();
        const again = createDeferServer({ format });
        again.failNote = () => true;
        view.render(notes(clientOf(again), true));
        await until(() => expect(view.text()).toBe('first;note null; errors the note of t1 failed at todo.note'));
      },
    );
  });

  // On both caches: without one, page one is held as the first render received it (urql sends a
  // request each time something subscribes to a query whose request ended), see `open` in pages.ts.
  describe("a feed's rows", () => {
    it('a server that answers in one piece: page one and a page loadMore() adds, one request each, also without a cache', async () => {
      reset();
      const server = createDeferServer({ format: 'single' });
      const client = clientOf(server);
      const log = requestLog(client);
      view.render(feedPage(client));
      await until(() => expect(view.text()).toBe('first:hello;+'));
      void suite.feedShown!.loadMore();
      await until(() => expect(view.text()).toBe('first:hello;second:hiyo;'));
      expect(server.requests.map((request) => request.variables)).toEqual([
        { offset: 0, limit: 1 },
        { offset: 1, limit: 1 },
      ]);
      expect(log.parts).toEqual([]);
      expect(log.sent).toEqual([
        'page TodoFeed_todoListPagesQuery (mount)',
        expect.stringMatching(/^page TodoFeed_todoListPagesQuery \(page\) after \d+$/),
      ]);
      log.stop();
    });

    it("page one and a page loadMore() adds show their first payload, then each row's part: one request each", async () => {
      reset();
      const server = createDeferServer();
      const first = gate();
      const second = gate();
      server.hold = (request) => (request === 0 ? first.promise : second.promise);
      const client = clientOf(server);
      const log = requestLog(client);
      view.render(feedPage(client));
      await until(() => expect(view.text()).toBe('first:…;+'));
      first.release();
      await until(() => expect(view.text()).toBe('first:hello;+'));
      void suite.feedShown!.loadMore();
      await until(() => expect(view.text()).toBe('first:hello;second:…;'));
      second.release();
      await until(() => expect(view.text()).toBe('first:hello;second:hiyo;'));
      expect(server.requests.map((request) => request.variables)).toEqual([
        { offset: 0, limit: 1 },
        { offset: 1, limit: 1 },
      ]);
      expect(log.parts).toEqual([
        'page TodoFeed_todoListPagesQuery: first part',
        'page TodoFeed_todoListPagesQuery: TodoFeed_Row_Comments at todoList.0',
        'page TodoFeed_todoListPagesQuery: complete',
        'page TodoFeed_todoListPagesQuery: first part',
        'page TodoFeed_todoListPagesQuery: TodoFeed_Row_Comments at todoList.0',
        'page TodoFeed_todoListPagesQuery: complete',
      ]);
      expect(log.sent).toEqual([
        'page TodoFeed_todoListPagesQuery (mount)',
        expect.stringMatching(/^page TodoFeed_todoListPagesQuery \(page\) after \d+$/),
      ]);
      log.stop();
    });

    it('refetch(feed) shows what it brings once complete: the rows on screen stay, no pending', async () => {
      reset();
      const server = createDeferServer();
      const refetched = gate();
      server.hold = (request) => (request === 1 ? refetched.promise : undefined);
      view.render(feedPage(clientOf(server)));
      await until(() => expect(view.text()).toBe('first:hello;+'));
      server.todos[0]!.text = 'renamed';
      server.todos[0]!.comments = [{ id: 'c9', body: 'new' }];
      const done = suite.shown.refetch!();
      await until(() => expect(server.payloads[1]).toHaveLength(1));
      expect(view.text()).toBe('first:hello;+');
      refetched.release();
      await done;
      await until(() => expect(view.text()).toBe('renamed:new;+'));
      // Its first payload came before the rest (the stream is in order): never rendered.
      expect(shownTexts).not.toContain('renamed (no comments yet)');
    });

    it.each(['incremental', 'event-stream'] as Format[])(
      'a row whose part failed shows its fallback, the rest stays; retry asks the page again (%s)',
      async (format) => {
        reset();
        const server = createDeferServer({ format });
        server.failComments = (request) => request === 0;
        const client = clientOf(server);
        const log = requestLog(client);
        view.render(feedPage(client));
        await until(() =>
          expect(view.text()).toBe(
            'first:failed: TodoFeed_todoListPagesQuery failed at todoList.0.comments: the comments of t1 failed;+',
          ),
        );
        click();
        await until(() => expect(view.text()).toBe('first:hello;+'));
        expect(server.requests).toHaveLength(2);
        expect(log.sent).toEqual([
          'page TodoFeed_todoListPagesQuery (mount)',
          'page TodoFeed_todoListPagesQuery (refetch: retry)',
        ]);
        log.stop();
      },
    );
  });

  describe('mutations and values no query handed out', () => {
    it('a subscription event that inserts into a list of a part still coming: the row shows with the part once it is in, and nothing is asked', async () => {
      reset();
      const server = createDeferServer();
      const comments = gate();
      server.hold = () => comments.promise;
      let sink: { next(value: unknown): void } | undefined;
      const transport = subscriptionExchange({
        forwardSubscription: () => ({
          subscribe: (observer: { next(value: unknown): void }) => ((sink = observer), { unsubscribe: () => {} }),
        }),
      });
      const client = new Client({
        url: 'http://localhost/graphql',
        exchanges: [...(documentCache ? [cacheExchange] : []), transport, fetchExchange],
        fetch: server.fetch,
        preferGetMethod: false,
      });
      const commentAdded: OperationArtifact = {
        kind: 'subscription',
        name: 'CommentAddedSubscription',
        id: 'comment-added',
        document: 'subscription CommentAddedSubscription { commentAdded { __typename body id } }',
        typenames: ['Comment'],
        entities: { Comment: { keys: ['id'], fields: ['body'] }, Todo: { keys: ['id'], fields: [] } },
      };
      // `startSubscription().commentAdded({ insert: { into: todo.comments({ first: 20 }), at: 'end' } })`, compiled.
      function Listener() {
        bindings.startSubscription()(commentAdded, 'commentAdded', {}, undefined, {
          insert: {
            into: { parent: { __typename: 'Todo', id: 't1' }, key: 'comments', type: 'Comment', args: { first: 20 } },
            at: 'end',
          },
        });
        return null;
      }
      view.render(
        h(
          bindings.Provider,
          { value: client },
          h(Listener, null),
          h(
            bindings.QueryBoundary,
            { pending: h('p', null, 'loading page'), fallback: (error: Error) => `page failed: ${error.message}` },
            h(TodoPage, { id: 't1', options: { artifact: { ...todoPage, typenames: ['Comment', 'Todo', 'User'] } } }),
          ),
        ),
      );
      await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
      await until(() => expect(sink).toBeDefined());
      sink!.next({ data: { commentAdded: { __typename: 'Comment', body: 'live', id: 'c7' } } });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(view.text()).toBe('first;viewer me;Loading comments…');
      comments.release();
      await until(() => expect(view.text()).toBe('first;viewer me;hellolive'));
      expect(server.requests).toHaveLength(1);
    });

    it("a mutation between parts: neither its optimistic value nor its result writes the part's field; the part shows once it came, the mutation's text stays", async () => {
      reset();
      const server = createDeferServer();
      const comments = gate();
      // The first load's part waits, and the re-ask's (request 2, sent at once, see below); the mutation's (1) does not.
      server.hold = (request) => (request === 1 ? undefined : comments.promise);
      const client = clientOf(server);
      const log = requestLog(client);
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
      const done = suite.shown.mutate!(
        renameTodo,
        'renameTodo',
        { id: 't1', text: 'renamed' },
        { optimistic: { id: 't1', text: 'renamed', comments: [{ id: 'c9', body: 'optimistic' }] } },
      );
      await until(() => expect(view.text()).toBe('renamed;viewer me;Loading comments…'));
      await done;
      expect(view.text()).toBe('renamed;viewer me;Loading comments…');
      comments.release();
      await until(() => expect(view.text()).toBe('renamed;viewer me;hello'));
      // Neither the optimistic comments nor the mutation's ever rendered: the part's did, once it came.
      expect(shownTexts.filter((text) => text.startsWith('comments'))).toEqual(
        expect.arrayContaining(['comments hello']),
      );
      expect(shownTexts.filter((text) => text.startsWith('comments') && text !== 'comments hello')).toEqual([]);
      // Once its first part showed, the page is a view: urql's document cache asks it again after
      // a mutation of its types (the result cannot patch a field the part has not brought yet), and
      // that answer shows once complete. It is sent as the mutation settles, beside the first load's
      // response still coming (ledger.ts, rule 2): whichever of the two answers last is from before the other.
      await until(() =>
        expect(log.sent).toEqual([
          expect.stringMatching(/^query TodoPageQuery \(mount\)/),
          'mutation renameTodo (call)',
          expect.stringMatching(/^query TodoPageQuery \(mutation: renameTodo\) after \d+/),
        ]),
      );
      log.stop();
    });

    it('a refetch() after a mutation that settled while the first load is still in parts sends its own request at once and resolves (QA11 2)', async () => {
      reset();
      const server = createDeferServer();
      const comments = gate();
      server.hold = (request) => (request === 0 ? comments.promise : undefined);
      const client = clientOf(server);
      const log = requestLog(client);
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
      await suite.shown.mutate!(renameTodo, 'renameTodo', { id: 't1', text: 'renamed' }, { refetch: false });
      const before = server.requests.filter((request) => request.operation === 'TodoPageQuery').length;
      let settled = 'waiting';
      void suite.shown.refetch!().then(
        () => (settled = 'resolved'),
        (error: Error) => (settled = `rejected: ${error.message}`),
      );
      // urql forwards nothing of a key whose response still says more comes: the ledger forwards
      // it all the same, the response from before the write still coming (ledger.ts, rule 2).
      await until(() =>
        expect(server.requests.filter((request) => request.operation === 'TodoPageQuery').length - before).toBe(1),
      );
      await until(() => expect(settled).toBe('resolved'));
      await until(() => expect(view.text()).toBe('renamed;viewer me;hello'));
      expect(log.sent).toEqual([
        'query TodoPageQuery (mount)',
        'mutation renameTodo (call)',
        expect.stringMatching(/^query TodoPageQuery \(refetch\)/),
      ]);
      comments.release();
      log.stop();
    });

    // A page whose render commits from the cache, its part in, while a mutation's result is on
    // its way: urql subscribes in an effect after the commit, and the result can land in
    // between. urql's document cache lets go of the page as it asks it again: it is asked once,
    // for the mutation, whether the result lands as the page commits or once it is subscribed.
    (documentCache ? it : it.skip)(
      "a page with its part that commits while a mutation's result is on its way is asked once for it, before urql subscribes or after",
      async () => {
        const effects = view.effects!;
        function Gate({ window, release, order }: { window: boolean; release: () => void; order: string[] }) {
          effects.useLayoutEffect(() => {
            order.push('commit');
            if (window) release();
          }, []);
          effects.useEffect(() => {
            order.push('effects');
            if (!window) release();
          }, []);
          return null;
        }
        const run = async (window: boolean) => {
          reset();
          const server = createDeferServer();
          const client = clientOf(server);
          const log = requestLog(client);
          view.render(page(client));
          await until(() => expect(view.text()).toBe('first;viewer me;hello'));
          const mutate = suite.shown.mutate!;
          // Another page of the app: the cache keeps the page's result, both parts in.
          view.render(h(bindings.Provider, { value: client }, h('p', null, 'elsewhere')));
          await until(() => expect(view.text()).toBe('elsewhere'));
          const result = gate();
          const order: string[] = [];
          const sent = server.requests.length;
          server.late = (number) => (number === sent ? result.promise : undefined);
          log.clear();
          const done = mutate(renameTodo, 'renameTodo', { id: 't1', text: 'renamed' }).then(
            () => void order.push('answered'),
          );
          await until(() => expect(server.requests).toHaveLength(sent + 1));
          view.render(
            h(
              bindings.Provider,
              { value: client },
              h(
                bindings.QueryBoundary,
                { pending: h('p', null, 'loading page'), fallback: (error: Error) => `page failed: ${error.message}` },
                h(TodoPage, { id: 't1' }),
                h(Gate, { window, release: result.release, order }),
              ),
            ),
          );
          await done;
          await until(() => expect(order).toContain('effects'));
          await until(() => expect(view.text()).toBe('renamed;viewer me;hello'));
          await task();
          const outcome = {
            order,
            text: view.text(),
            asked: server.requests.slice(sent + 1).map((request) => request.operation),
            sent: log.sent.map((line) => line.replace(/ after \d+$/, '')),
          };
          log.stop();
          view.unmount();
          return outcome;
        };
        const early = await run(true);
        const late = await run(false);
        expect(early.order).toEqual(['commit', 'answered', 'effects']);
        expect(late.order).toEqual(['commit', 'effects', 'answered']);
        const { order: _early, ...inWindow } = early;
        const { order: _late, ...after } = late;
        expect(inWindow).toEqual(after);
        expect(after).toEqual({
          text: 'renamed;viewer me;hello',
          asked: ['TodoPageQuery'],
          sent: ['mutation renameTodo (call)', 'query TodoPageQuery (mutation: renameTodo)'],
        });
      },
    );

    it("a value no query handed out (an inserted row, a fixture) renders through <Later> at once when it has the part's fields", async () => {
      reset();
      const todo = { id: 'new', comments: [{ id: 'c1', body: 'inserted' }] };
      view.render(
        h(
          bindings.Later,
          {
            pending: h(Pending, null),
            fallback: (error: Error) => `failed: ${error.message}`,
            $parts: [{ label: 'TodoPage_Comments', of: todo, has: [['comments', '*', 'body']] }],
          },
          h(Comments, { todo }),
        ),
      );
      await until(() => expect(view.text()).toBe('inserted'));
      expect(renders.pending).toBe(0);
    });
  });
}
