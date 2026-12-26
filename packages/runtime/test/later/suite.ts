/**
 * `<Later>`: one response delivered in parts (`@defer`), run in React and Preact (`react-later.test.ts`,
 * `preact-later.test.ts`) behind graphql-js 17.1's incremental delivery in a real multipart `Response`
 * (see `../incremental.ts`). Every wait is for an event: a part is held at the server until the test
 * releases it. Here: the set-up every part shares (the components on screen, the renders they counted,
 * what they showed, and the cases run behind more than one cache), and the parts by subject, called in
 * the order they were written; the parts run behind the document cache and without a cache run inside
 * that `describe.each`. The artifacts are in `../later.ts`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { OperationArtifact } from '../../src/index.ts';
import { requestLog } from '../../src/testing.ts';
import { createDeferServer, gate, type Format } from '../incremental.ts';
import { CACHES, task, todoFeed, todoPage, todosPage, twoParts } from '../later.ts';
import { type View, until } from '../scenarios.ts';
import { afterFirstLoad } from './after-first-load.ts';
import { firstLoads } from './first-loads.ts';
import { graphcacheParts } from './graphcache.ts';
import { mockClientParts } from './mock-client.ts';
import { retryAlone } from './retry-alone.ts';

export function laterScenarios(
  view: View,
  bindings: any,
  memo: (component: any) => any,
  lazy: (load: () => Promise<{ default: any }>) => any,
): void {
  const suite = createLaterSuite(view, bindings, memo, lazy);
  describe.each(CACHES)('%s', (cache) => {
    /** The server's client behind the cache of this run. */
    const clientOf = (server: ReturnType<typeof createDeferServer>) => server.client(cache === 'document cache');
    const documentCache = cache === 'document cache';
    firstLoads(suite, cache, clientOf, documentCache);
    afterFirstLoad(suite, cache, clientOf, documentCache);
  });
  graphcacheParts(suite);
  mockClientParts(suite);
  retryAlone(suite);
}

/** The components, their render counts and what they showed, and the cases the parts run behind more than one cache, with the hook that unmounts the view after each test. */
function createLaterSuite(
  view: View,
  bindings: any,
  memo: (component: any) => any,
  lazy: (load: () => Promise<{ default: any }>) => any,
) {
  const { h } = view;
  afterEach(() => view.unmount());
  const renders = { page: 0, sibling: 0, comments: 0, pending: 0, failed: 0, loading: 0 };
  /**
   * What each render of a todo (the page's, a feed's row) and of its comments showed: a check that
   * something never showed counts renders instead of waiting a while.
   */
  const shownTexts: string[] = [];
  const reset = () => {
    Object.assign(renders, { page: 0, sibling: 0, comments: 0, pending: 0, failed: 0, loading: 0 });
    shownTexts.length = 0;
  };
  const noteTodo = (todo: object & { text: string }) =>
    shownTexts.push(`${todo.text}${'comments' in todo ? '' : ' (no comments yet)'}`);
  /** What the page shows, for a check that it did. */
  let shown: {
    data?: unknown;
    refetch?: () => Promise<void>;
    mutate?: (artifact: OperationArtifact, field: string, variables: object, options?: object) => Promise<unknown>;
  } = {};

  const Sibling = memo(function Sibling({ viewer }: { viewer: { name: string } }) {
    renders.sibling++;
    return h('span', null, `viewer ${viewer.name};`);
  });
  /** The page's Suspense fallback: counted, for a check that it never showed. */
  function LoadingPage() {
    renders.loading++;
    return h('p', null, 'loading page');
  }
  function Pending() {
    renders.pending++;
    return h('p', null, 'Loading comments…');
  }
  function Comments({ todo }: { todo: { comments: { body: string }[] } }) {
    renders.comments++;
    shownTexts.push(`comments ${todo.comments.map((comment) => comment.body).join(',')}`);
    return h('ul', null, ...todo.comments.map((comment) => h('li', null, comment.body)));
  }
  /** What a page passes on: its query's options, and its `<Later>`'s `has` (the comments' fields unless given). */
  interface PageOptions {
    query?: { pollInterval?: number; keepPrevious?: boolean };
    /** The page's query, when not `todoPage` (the same, its document stripped). */
    artifact?: OperationArtifact;
    has?: string[][];
  }
  function TodoPage({ id, options }: { id: string; options?: PageOptions }) {
    renders.page++;
    const data = bindings.startQuery(options?.artifact ?? todoPage, { id }, options?.query);
    const mutate = bindings.startMutation();
    shown = { data, refetch: () => bindings.refetch(data), mutate };
    const todo = data.todo;
    noteTodo(todo);
    return h(
      'article',
      null,
      h('h1', null, `${todo.text};`),
      h(Sibling, { viewer: data.viewer }),
      h(
        bindings.Later,
        {
          pending: h(Pending, null),
          fallback: (error: Error, retry: () => void) => (
            renders.failed++,
            h('button', { onClick: retry }, `failed: ${error.message}`)
          ),
          $parts: [
            {
              label: 'TodoPage_Comments',
              of: todo,
              has: options?.has ?? [
                ['comments', '*', 'body'],
                ['comments', '*', 'id'],
              ],
            },
          ],
        },
        h(Comments, { todo }),
      ),
    );
  }
  const page = (client: unknown, id = 't1', options?: PageOptions) =>
    h(
      bindings.Provider,
      { value: client },
      h(
        bindings.QueryBoundary,
        { pending: h(LoadingPage, null), fallback: (error: Error) => `page failed: ${error.message}` },
        h(TodoPage, { id, options }),
      ),
    );
  /** Clicks the fallback's retry. */
  const click = () => view.reset();

  let feedShown: { loadMore(): Promise<void> } | undefined;
  function Row({
    todo,
    label = 'TodoFeed_Row_Comments',
  }: {
    todo: { text: string; comments: { body: string }[] };
    label?: string;
  }) {
    noteTodo(todo);
    return h(
      'li',
      null,
      `${todo.text}:`,
      h(
        bindings.Later,
        {
          pending: h('span', null, '…'),
          fallback: (error: Error, retry: () => void) => h('button', { onClick: retry }, `failed: ${error.message}`),
          $parts: [
            {
              label,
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
      ';',
    );
  }
  function TodoFeed() {
    const feed = bindings.startPages(
      todoFeed,
      (offset = 0) => [{ offset, limit: 1 }, offset],
      (query: { todoList: unknown[] }) => query.todoList,
      (_page: unknown, offset: number) => (offset === 0 ? 1 : undefined),
    );
    feedShown = feed;
    shown = { data: feed, refetch: () => bindings.refetch(feed) };
    return h(
      'ul',
      null,
      ...feed.pages.flat().map((todo: { id: string }) => h(Row, { key: todo.id, todo })),
      feed.hasMore ? '+' : '',
    );
  }
  function Todos() {
    const data = bindings.startQuery(todosPage);
    return h(
      'ul',
      null,
      ...data.todos.map((todo: { id: string; text: string; comments: { body: string }[] }) =>
        h(Row, { key: todo.id, todo, label: 'Todos_Row_Comments' }),
      ),
    );
  }
  const feedPage = (client: unknown) =>
    h(
      bindings.Provider,
      { value: client },
      h(
        bindings.QueryBoundary,
        { pending: h('p', null, 'loading feed'), fallback: (error: Error) => `feed failed: ${error.message}` },
        h(TodoFeed, null),
      ),
    );

  function TwoParts({ id }: { id: string }) {
    const todo = bindings.startQuery(twoParts, { id }).todo;
    return h(
      'article',
      null,
      `${todo.text};`,
      h(
        bindings.Later,
        {
          pending: 'comments…;',
          fallback: (error: Error) => `comments failed: ${error.message};`,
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
        {
          pending: 'note…;',
          fallback: (error: Error) => `note failed: ${error.message};`,
          $parts: [{ label: 'Two_Note', of: todo, has: [['note']] }],
        },
        h(function Note() {
          return `note ${todo.note};`;
        }, null),
      ),
    );
  }

  /**
   * A stream cut right after one of two parts: the part that came shows, the other says
   * it did not arrive. With Graphcache the results of the part, of the cut and Graphcache's read of
   * its cache (`partial`: the other part's fields missing) come in one task, and Preact renders the last.
   */
  const cutBetweenParts = (clientOf: (server: ReturnType<typeof createDeferServer>) => unknown) => {
    it.each(['incremental', 'event-stream'] as Format[])(
      'a stream cut between two parts: the part that came shows, the other says it did not arrive (%s)',
      async (format) => {
        reset();
        const server = createDeferServer({ format });
        const comments = gate();
        // The note comes first (nothing holds it), the comments are held; the stream ends after two payloads.
        server.hold = () => comments.promise;
        server.cutAfter = () => 2;
        view.render(
          h(
            bindings.Provider,
            { value: clientOf(server) },
            h(
              bindings.QueryBoundary,
              { pending: 'loading page', fallback: (error: Error) => `page failed: ${error.message}` },
              h(TwoParts, { id: 't1' }),
            ),
          ),
        );
        await until(() => expect(view.text()).toContain('note n1;'));
        comments.release();
        await until(() =>
          expect(view.text()).toBe('first;comments failed: the part Two_Comments did not arrive;note n1;'),
        );
      },
    );
  };

  const refetchAfterFailedPart = (clientOf: (server: ReturnType<typeof createDeferServer>) => unknown) => {
    it("a part that failed, then the app's refetch() brings it: the part shows, the fallback goes", async () => {
      reset();
      const server = createDeferServer();
      server.failComments = (request) => request === 0;
      const client = clientOf(server);
      const log = requestLog(client as Parameters<typeof requestLog>[0]);
      view.render(page(client));
      await until(() =>
        expect(view.text()).toBe(
          'first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed',
        ),
      );
      await shown.refetch!();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (refetch)']);
      log.stop();
    });

    it('a part that failed, then a refetch() whose part fails again: the fallback stays', async () => {
      reset();
      const server = createDeferServer();
      server.failComments = () => true;
      view.render(page(clientOf(server)));
      await until(() =>
        expect(view.text()).toBe(
          'first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed',
        ),
      );
      await shown.refetch!().catch(() => {});
      expect(server.requests).toHaveLength(2);
      await task();
      expect(view.text()).toBe(
        'first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed',
      );
    });
  };

  /**
   * A refetch and a poll whose part fails: an answer never replaces data on screen with
   * less, so the comments on screen stay, and the `<Later>` never falls back (its fallback is for a
   * part that was never in); the refetch rejects. The next answer that is complete shows.
   */
  const failedRefresh = (clientOf: (server: ReturnType<typeof createDeferServer>) => unknown) => {
    it('a refetch whose part fails rejects and keeps the comments on screen, never the fallback; the next refetch shows', async () => {
      reset();
      const server = createDeferServer();
      server.failComments = (request) => request === 1;
      view.render(page(clientOf(server)));
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      const rendered = renders.page;
      const outcome = await shown.refetch!().then(
        () => 'resolved',
        (error: Error) => `rejected: ${error.message}`,
      );
      expect(outcome).toMatch(/^rejected: .*the comments of t1 failed/);
      // The page rendered with the failed answer in: what it shows then is what stays.
      await until(() => expect(renders.page).toBeGreaterThan(rendered));
      expect(view.text()).toBe('first;viewer me;hello');
      // As after every failed refresh: the data on screen is the answer it came from, not stale.
      expect(bindings.isStale(shown.data)).toBe(false);
      server.todos[0]!.comments = [{ id: 'c9', body: 'new' }];
      await shown.refetch!();
      await until(() => expect(view.text()).toBe('first;viewer me;new'));
      // Every render of the comments between: the ones on screen, then the new ones.
      expect(renders.failed).toBe(0);
      expect(shownTexts.filter((text) => text.startsWith('comments'))).toEqual(
        expect.arrayContaining(['comments hello', 'comments new']),
      );
      expect(
        shownTexts.filter(
          (text) => text.startsWith('comments') && text !== 'comments hello' && text !== 'comments new',
        ),
      ).toEqual([]);
    });

    it('a poll whose part fails keeps the comments on screen, never the fallback; the next poll shows', async () => {
      reset();
      const server = createDeferServer();
      server.failComments = (request) => request === 1;
      const polled = gate();
      // The poll after the failed one waits for the test: the comments change before it is answered.
      server.hold = (request) => (request === 2 ? polled.promise : undefined);
      view.render(page(clientOf(server), 't1', { query: { pollInterval: 30 } }));
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      // The failed poll's response is complete (its part's errors in), and the next poll is sent.
      await until(() => expect(server.requests.length).toBeGreaterThanOrEqual(3));
      expect(view.text()).toBe('first;viewer me;hello');
      server.todos[0]!.comments = [{ id: 'c9', body: 'new' }];
      polled.release();
      await until(() => expect(view.text()).toBe('first;viewer me;new'));
      expect(renders.failed).toBe(0);
    });
  };
  const clientSwitch = (clientOf: (server: ReturnType<typeof createDeferServer>) => unknown) => {
    it("a <Later> showing a part's failure, then the Provider's client changes: the other client's data and part show; back, the first client's failure", async () => {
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
  };
  return {
    view,
    bindings,
    lazy,
    h,
    renders,
    shownTexts,
    reset,
    Pending,
    Comments,
    TodoPage,
    page,
    click,
    Todos,
    feedPage,
    cutBetweenParts,
    refetchAfterFailedPart,
    failedRefresh,
    clientSwitch,
    get shown() {
      return shown;
    },
    set shown(value) {
      shown = value;
    },
    get feedShown() {
      return feedShown;
    },
    set feedShown(value) {
      feedShown = value;
    },
  };
}

export type LaterSuite = ReturnType<typeof createLaterSuite>;
