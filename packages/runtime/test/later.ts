/**
 * `<Later>`: one response delivered in parts (`@defer`). The same scenarios run in React and
 * Preact (`react-later.test.ts`, `preact-later.test.ts`), behind graphql-js 17.1's incremental
 * delivery in a real multipart `Response` (see `incremental.ts`). Every wait is for an event:
 * a part is held at the server until the test releases it.
 */
import { Client, cacheExchange, composeExchanges, fetchExchange, subscriptionExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { persistedExchange } from '@urql/exchange-persisted';
import { afterEach, describe, expect, it } from 'vitest';
import { connect } from '../src/client.ts';
import { afterCacheExchange, persistedHash, toDocument, type OperationArtifact } from '../src/index.ts';
import { mockClientOf, requestLog } from '../src/testing.ts';
import { SchemaModel, schemaTable } from '../../compiler/src/index.ts';
import type { SchemaTable } from '../src/mock-client.ts';
import { createDeferServer, gate, sdl, type Format } from './incremental.ts';
import { type View, until } from './scenarios.ts';

export const todoPage: OperationArtifact = {
  kind: 'query',
  id: 'todo-page',
  name: 'TodoPageQuery',
  document: `query TodoPageQuery($id: ID!) { viewer { __typename id name } todo(id: $id) { __typename id text ...Comments_todo @defer(label: "TodoPage_Comments") } }
    fragment Comments_todo on Todo { comments(first: 20) { __typename body id } id }`,
  parts: [{ label: 'TodoPage_Comments', fragment: 'Comments_todo', path: ['todo'] }],
};

/** The page's note, deferred: a nullable field of a part (a resolver that throws gives null and an error). */
export const notePage: OperationArtifact = {
  kind: 'query',
  id: 'note-page',
  name: 'NotePageQuery',
  document: `query NotePageQuery($id: ID!) { todo(id: $id) { __typename id text ...Note_todo @defer(label: "NotePage_Note") } }
    fragment Note_todo on Todo { note id }`,
  parts: [{ label: 'NotePage_Note', fragment: 'Note_todo', path: ['todo'] }],
};

/** Two parts on one object, each in a `<Later>` of its own: the comments and the note. */
export const twoParts: OperationArtifact = {
  kind: 'query',
  id: 'two-parts',
  name: 'TwoPartsQuery',
  document: `query TwoPartsQuery($id: ID!) { todo(id: $id) { __typename id text ...Comments_todo @defer(label: "Two_Comments") ...Note_todo @defer(label: "Two_Note") } }
    fragment Comments_todo on Todo { comments(first: 20) { __typename body id } id }
    fragment Note_todo on Todo { note id }`,
  parts: [
    { label: 'Two_Comments', fragment: 'Comments_todo', path: ['todo'] },
    { label: 'Two_Note', fragment: 'Note_todo', path: ['todo'] },
  ],
};

/**
 * A part's retry as the compiler writes it with `refetch: { Todo: 'todo' }` in the config: the part's
 * fragment on its object, asked by `todo(id:)` with the object's key (see compiler/src/link/later.ts).
 */
const retryOf = (label: string, fragment: string, selection: string): NonNullable<OperationArtifact['parts']>[number]['retry'] => ({
  name: `${label}_retry`,
  id: `${label}_retry`,
  document: `query ${label}_retry($key_id: ID!) { todo(id: $key_id) { __typename ... on Todo { id } ...${fragment} @defer(label: "${label}") } }
    fragment ${fragment} on Todo { ${selection} }`,
  by: 'todo',
  keys: { key_id: 'id' },
  variables: [],
});

/** The page's query, its part asked alone by a `<Later>`'s retry. */
export const todoPageAlone: OperationArtifact = {
  ...todoPage,
  id: 'todo-page-alone',
  parts: [{ label: 'TodoPage_Comments', fragment: 'Comments_todo', path: ['todo'], retry: retryOf('TodoPage_Comments', 'Comments_todo', 'comments(first: 20) { __typename body id } id') }],
};

/** Two parts on one object, each asked alone by its `<Later>`'s retry. */
export const twoPartsAlone: OperationArtifact = {
  ...twoParts,
  id: 'two-parts-alone',
  parts: [
    { label: 'Two_Comments', fragment: 'Comments_todo', path: ['todo'], retry: retryOf('Two_Comments', 'Comments_todo', 'comments(first: 20) { __typename body id } id') },
    { label: 'Two_Note', fragment: 'Note_todo', path: ['todo'], retry: retryOf('Two_Note', 'Note_todo', 'note id') },
  ],
};

/** `startPages((query, offset = 0) => query.todoList({ offset, limit: 1 }), ...)`, each row's comments in a `<Later>`. */
export const todoFeed: OperationArtifact = {
  kind: 'query',
  id: 'todo-feed',
  name: 'TodoFeed_todoListPagesQuery',
  document: `query TodoFeed_todoListPagesQuery($offset: Int!, $limit: Int!) { todoList(offset: $offset, limit: $limit) { __typename id text ...Comments_todo @defer(label: "TodoFeed_Row_Comments") } }
    fragment Comments_todo on Todo { comments(first: 20) { __typename body id } id }`,
  parts: [{ label: 'TodoFeed_Row_Comments', fragment: 'Comments_todo', path: ['todoList', '*'] }],
};

/** A list (not a feed) whose rows each have a part. */
export const todosPage: OperationArtifact = {
  kind: 'query',
  id: 'todos-page',
  name: 'TodosPageQuery',
  document: `query TodosPageQuery { todos { __typename id text ...Comments_todo @defer(label: "Todos_Row_Comments") } }
    fragment Comments_todo on Todo { comments(first: 20) { __typename body id } id }`,
  parts: [{ label: 'Todos_Row_Comments', fragment: 'Comments_todo', path: ['todos', '*'] }],
};

/** `mutation.renameTodo({ id, text }, { optimistic })`, selecting the part's field too. */
const renameTodo: OperationArtifact = {
  kind: 'mutation',
  name: 'RenameTodoMutation',
  id: 'RenameTodoMutation',
  document: 'mutation RenameTodoMutation($id: ID!, $text: String!) { renameTodo(id: $id, text: $text) { __typename id text comments(first: 20) { __typename body id } } }',
  typenames: ['Todo'],
  optimistic: { keys: { Todo: ['id'] } },
};

/** The caches every scenario runs behind (Graphcache: see its own scenarios below). */
const CACHES = ['document cache', 'no cache'] as const;

/** A task: what was queued before it ran. */
const task = () => new Promise((resolve) => setTimeout(resolve, 0));

export function laterScenarios(view: View, bindings: any, memo: (component: any) => any, lazy: (load: () => Promise<{ default: any }>) => any) {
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
  const noteTodo = (todo: object & { text: string }) => shownTexts.push(`${todo.text}${'comments' in todo ? '' : ' (no comments yet)'}`);
  /** What the page shows, for a check that it did. */
  let shown: { data?: unknown; refetch?: () => Promise<void>; mutate?: (artifact: OperationArtifact, field: string, variables: object, options?: object) => Promise<unknown> } = {};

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
          fallback: (error: Error, retry: () => void) => (renders.failed++, h('button', { onClick: retry }, `failed: ${error.message}`)),
          $parts: [{ label: 'TodoPage_Comments', of: todo, has: options?.has ?? [['comments', '*', 'body'], ['comments', '*', 'id']] }],
        },
        h(Comments, { todo }),
      ),
    );
  }
  const page = (client: unknown, id = 't1', options?: PageOptions) =>
    h(bindings.Provider, { value: client }, h(bindings.QueryBoundary, { pending: h(LoadingPage, null), fallback: (error: Error) => `page failed: ${error.message}` }, h(TodoPage, { id, options })));
  /** Clicks the fallback's retry. */
  const click = () => view.reset();

  let feedShown: { loadMore(): Promise<void> } | undefined;
  function Row({ todo, label = 'TodoFeed_Row_Comments' }: { todo: { text: string; comments: { body: string }[] }; label?: string }) {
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
          $parts: [{ label, of: todo, has: [['comments', '*', 'body'], ['comments', '*', 'id']] }],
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
    return h('ul', null, ...feed.pages.flat().map((todo: { id: string }) => h(Row, { key: todo.id, todo })), feed.hasMore ? '+' : '');
  }
  function Todos() {
    const data = bindings.startQuery(todosPage);
    return h('ul', null, ...data.todos.map((todo: { id: string; text: string; comments: { body: string }[] }) => h(Row, { key: todo.id, todo, label: 'Todos_Row_Comments' })));
  }
  const feedPage = (client: unknown) =>
    h(bindings.Provider, { value: client }, h(bindings.QueryBoundary, { pending: h('p', null, 'loading feed'), fallback: (error: Error) => `feed failed: ${error.message}` }, h(TodoFeed, null)));

  /**
   * A refetch and a poll whose part fails (QA11 #1): an answer never replaces data on screen with
   * less, so the comments on screen stay, and the `<Later>` never falls back (its fallback is for a
   * part that was never in); the refetch rejects. The next answer that is complete shows.
   */
  function TwoParts({ id }: { id: string }) {
    const todo = bindings.startQuery(twoParts, { id }).todo;
    return h(
      'article',
      null,
      `${todo.text};`,
      h(bindings.Later, { pending: 'comments…;', fallback: (error: Error) => `comments failed: ${error.message};`, $parts: [{ label: 'Two_Comments', of: todo, has: [['comments', '*', 'body'], ['comments', '*', 'id']] }] }, h(Comments, { todo })),
      h(bindings.Later, { pending: 'note…;', fallback: (error: Error) => `note failed: ${error.message};`, $parts: [{ label: 'Two_Note', of: todo, has: [['note']] }] }, h(function Note() {
        return `note ${todo.note};`;
      }, null)),
    );
  }

  /**
   * A stream cut right after one of two parts (QA11 #7): the part that came shows, the other says
   * it did not arrive. With Graphcache the results of the part, of the cut and Graphcache's read of
   * its cache (`partial`: the other part's fields missing) come in one task, and Preact renders the last.
   */
  const cutBetweenParts = (clientOf: (server: ReturnType<typeof createDeferServer>) => unknown) => {
    it.each(['incremental', 'event-stream'] as Format[])('a stream cut between two parts: the part that came shows, the other says it did not arrive (%s; QA11 #7)', async (format) => {
      reset();
      const server = createDeferServer({ format });
      const comments = gate();
      // The note comes first (nothing holds it), the comments are held; the stream ends after two payloads.
      server.hold = () => comments.promise;
      server.cutAfter = () => 2;
      view.render(h(bindings.Provider, { value: clientOf(server) }, h(bindings.QueryBoundary, { pending: 'loading page', fallback: (error: Error) => `page failed: ${error.message}` }, h(TwoParts, { id: 't1' }))));
      await until(() => expect(view.text()).toContain('note n1;'));
      comments.release();
      await until(() => expect(view.text()).toBe('first;comments failed: the part Two_Comments did not arrive;note n1;'));
    });
  };

  const refetchAfterFailedPart = (clientOf: (server: ReturnType<typeof createDeferServer>) => unknown) => {
    it("a part that failed, then the app's refetch() brings it: the part shows, the fallback goes", async () => {
      reset();
      const server = createDeferServer();
      server.failComments = (request) => request === 0;
      const client = clientOf(server);
      const log = requestLog(client as Parameters<typeof requestLog>[0]);
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed'));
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
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed'));
      await shown.refetch!().catch(() => {});
      expect(server.requests).toHaveLength(2);
      await task();
      expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed');
    });
  };

  const failedRefresh = (clientOf: (server: ReturnType<typeof createDeferServer>) => unknown) => {
    it('a refetch whose part fails rejects and keeps the comments on screen, never the fallback; the next refetch shows', async () => {
      reset();
      const server = createDeferServer();
      server.failComments = (request) => request === 1;
      view.render(page(clientOf(server)));
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      const rendered = renders.page;
      const outcome = await shown.refetch!().then(() => 'resolved', (error: Error) => `rejected: ${error.message}`);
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
      expect(shownTexts.filter((text) => text.startsWith('comments'))).toEqual(expect.arrayContaining(['comments hello', 'comments new']));
      expect(shownTexts.filter((text) => text.startsWith('comments') && text !== 'comments hello' && text !== 'comments new')).toEqual([]);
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

  describe.each(CACHES)('%s', (cache) => {
    /** The server's client behind the cache of this run. */
    const clientOf = (server: ReturnType<typeof createDeferServer>) => server.client(cache === 'document cache');
    const documentCache = cache === 'document cache';

    describe('a first load in parts', () => {

      it('a persisted operation whose document was stripped (only its id is sent): its parts show as they come, one request (README: "The label is in the document, so in the persisted id")', async () => {
        reset();
        const server = createDeferServer();
        const comments = gate();
        server.hold = () => comments.promise;
        // The server knows the document by its id (a manifest); the request carries the id, no text.
        const texts: (string | undefined)[] = [];
        const serve = server.fetch;
        const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body));
          texts.push(body.query);
          const query = body.query ?? (body.extensions?.persistedQuery?.sha256Hash === todoPage.id ? todoPage.document : undefined);
          return serve(input, { ...init, body: JSON.stringify({ ...body, query }) });
        }) as typeof globalThis.fetch;
        // A stripped document is built for production only (see `toDocument`).
        const environment = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        try {
          const stripped: OperationArtifact = { ...todoPage, document: undefined };
          const persist = persistedExchange({ generateHash: persistedHash as never, preferGetForPersistedQueries: false });
          const client = new Client({ url: 'http://localhost/graphql', exchanges: [...(documentCache ? [cacheExchange] : []), persist, fetchExchange], fetch, preferGetMethod: false });
          view.render(page(client, 't1', { artifact: stripped }));
          await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
          comments.release();
          await until(() => expect(view.text()).toBe('first;viewer me;hello'));
          expect(texts).toEqual([undefined]);
          expect(server.requests).toHaveLength(1);
        } finally {
          process.env.NODE_ENV = environment;
        }
      });

      it('a lazy component inside <Later>: its code loads once the part came, and pending shows until both are in (README: "its code loads when it renders, once the part came")', async () => {
        reset();
        const server = createDeferServer();
        const comments = gate();
        server.hold = () => comments.promise;
        let loads = 0;
        const code = gate();
        const LazyComments = lazy(async () => {
          loads++;
          await code.promise;
          return { default: Comments };
        });
        function LazyPage() {
          const todo = bindings.startQuery(todoPage, { id: 't1' }).todo;
          return h(
            'article',
            null,
            `${todo.text};`,
            h(bindings.Later, { pending: h(Pending, null), fallback: (error: Error) => `failed: ${error.message}`, $parts: [{ label: 'TodoPage_Comments', of: todo, has: [['comments', '*', 'body'], ['comments', '*', 'id']] }] }, h(LazyComments, { todo })),
          );
        }
        view.render(h(bindings.Provider, { value: clientOf(server) }, h(bindings.QueryBoundary, { pending: 'loading page', fallback: (error: Error) => `page failed: ${error.message}` }, h(LazyPage, null))));
        await until(() => expect(view.text()).toBe('first;Loading comments…'));
        expect(loads).toBe(0);
        comments.release();
        await until(() => expect(loads).toBe(1));
        // React keeps what the gate showed, hidden, beside the fallback while the code loads: pending either way.
        expect(view.text()).toMatch(/^first;(Loading comments…)+$/);
        code.release();
        await until(() => expect(view.text()).toBe('first;hello'));
        expect(server.requests).toHaveLength(1);
      });

      it.runIf(!!view.StrictMode)('StrictMode: a first load in parts is one request, and shows pending, then the part (QA11 L9)', async () => {
        reset();
        const server = createDeferServer();
        const comments = gate();
        server.hold = () => comments.promise;
        view.render(h(view.StrictMode, null, page(clientOf(server))));
        await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
        comments.release();
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(server.requests.length, JSON.stringify(server.aborted)).toBe(1);
      });
      it.each(['incremental', 'legacy', 'event-stream'] as Format[])('shows the first part, then the comments: one request, siblings off the path render once (%s)', async (format) => {
        reset();
        const server = createDeferServer({ format });
        const comments = gate();
        server.hold = () => comments.promise;
        const client = clientOf(server);
        const log = requestLog(client);
        view.render(page(client));
        await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
        expect(renders.comments).toBe(0);
        comments.release();
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(renders.sibling).toBe(1);
        expect(server.requests).toHaveLength(1);
        expect(log.sent).toEqual(['query TodoPageQuery (mount)']);
        expect(log.parts).toEqual(['query TodoPageQuery: first part', 'query TodoPageQuery: TodoPage_Comments at todo', 'query TodoPageQuery: complete']);
        expect(log.find((entry) => entry.outcome === 'network')!.parts).toEqual([{ label: 'TodoPage_Comments', path: ['todo'], outcome: 'arrived' }]);
        log.stop();
      });

      it('a server that answers in one piece: <Later> never shows pending', async () => {
        reset();
        const server = createDeferServer({ format: 'single' });
        const client = clientOf(server);
        const log = requestLog(client);
        view.render(page(client));
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(renders.pending).toBe(0);
        expect(log.parts).toEqual([]);
        log.stop();
      });

      it('a part that never comes: pending stays, and nothing else is asked', async () => {
        reset();
        const server = createDeferServer();
        server.hold = () => new Promise<void>(() => {});
        view.render(page(clientOf(server)));
        await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
        for (let round = 0; round < 3; round++) await task();
        expect(view.text()).toBe('first;viewer me;Loading comments…');
        expect(server.requests).toHaveLength(1);
      });
    });

    describe('the development guard', () => {
      it('a read of a part\'s field outside <Later> before the part came: says the part has not come, not that the operation does not select it', async () => {
        reset();
        const server = createDeferServer();
        const comments = gate();
        server.hold = () => comments.promise;
        function Peek({ id }: { id: string }) {
          const data = bindings.startQuery(todoPage, { id });
          return h('p', null, `${data.todo.comments.length} comments`);
        }
        view.render(h(bindings.Provider, { value: clientOf(server) }, h(bindings.QueryBoundary, { pending: h('p', null, 'loading page'), fallback: (error: Error) => `page failed: ${error.message}` }, h(Peek, { id: 't1' }))));
        await until(() => expect(view.text()).toContain('page failed'));
        expect(view.text()).toBe(
          'page failed: tactiql: "comments" was read from the data of TodoPageQuery at todo before it came: it arrives with the part TodoPage_Comments, ' +
            'which has not come yet. Read it in a component rendered inside <Later>, which renders it once the part is in.',
        );
        comments.release();
      });
    });

    describe('a part that does not arrive', () => {
      it.each(['incremental', 'legacy', 'event-stream'] as Format[])('fails: its <Later> shows the fallback with the error, the rest stays; retry asks again and shows it when complete (%s)', async (format) => {
        reset();
        const server = createDeferServer({ format });
        server.failComments = (request) => request === 0;
        const again = gate();
        server.hold = (request) => (request === 1 ? again.promise : undefined);
        const client = clientOf(server);
        const log = requestLog(client);
        view.render(page(client));
        await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed'));
        click();
        // Asked again: what is on screen stays, and the part shows once the response is complete.
        await until(() => expect(server.requests).toHaveLength(2));
        expect(view.text()).toBe('first;viewer me;Loading comments…');
        again.release();
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (refetch: retry)']);
        expect(log.parts).toEqual([
          'query TodoPageQuery: first part', 'query TodoPageQuery: TodoPage_Comments at todo failed', 'query TodoPageQuery: complete',
          'query TodoPageQuery: first part', 'query TodoPageQuery: TodoPage_Comments at todo', 'query TodoPageQuery: complete',
        ]);
        log.stop();
      });

      it.each(['incremental', 'event-stream'] as Format[])('the response ends without it (the stream is cut): the fallback says the part did not arrive (%s)', async (format) => {
        reset();
        const server = createDeferServer({ format });
        server.cutAfter = (request) => (request === 0 ? 1 : undefined);
        const client = clientOf(server);
        const log = requestLog(client);
        view.render(page(client));
        await until(() => expect(view.text()).toBe('first;viewer me;failed: the part TodoPage_Comments did not arrive'));
        click();
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(server.requests).toHaveLength(2);
        expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (refetch: retry)']);
        expect(log.parts).toEqual([
          'query TodoPageQuery: first part', 'query TodoPageQuery: ended without TodoPage_Comments at todo',
          'query TodoPageQuery: first part', 'query TodoPageQuery: TodoPage_Comments at todo', 'query TodoPageQuery: complete',
        ]);
        log.stop();
      });
    });

    it('a <Later> showing a part\'s failure, then the Provider\'s client changes: the other client\'s data and part show; back, the first client\'s failure (QA11 #13)', async () => {
      reset();
      const serverA = createDeferServer();
      serverA.failComments = () => true;
      const serverB = createDeferServer();
      serverB.todos[0]!.text = 'firstB';
      serverB.todos[0]!.comments = [{ id: 'c1', body: 'helloB' }];
      const [clientA, clientB] = [clientOf(serverA), clientOf(serverB)];
      view.render(page(clientA));
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed'));
      view.render(page(clientB));
      await until(() => expect(view.text()).toBe('firstB;viewer me;helloB'));
      // Back: the first client's failure is its own (its cache holds it, or it asks again and fails again).
      view.render(page(clientA));
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed'));
    });

    describe('a <Later> whose part tells nothing by its fields (has: [])', () => {
      it('pending until its response is complete, then its children: one request', async () => {
        reset();
        const server = createDeferServer();
        const comments = gate();
        server.hold = (request) => (request === 0 ? comments.promise : undefined);
        view.render(page(clientOf(server), 't1', { has: [] }));
        await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
        comments.release();
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(server.requests).toHaveLength(1);
      });

      it('its response complete with errors under its object: the fallback with them; retry shows the part', async () => {
        reset();
        const server = createDeferServer();
        server.failComments = (request) => request === 0;
        view.render(page(clientOf(server), 't1', { has: [] }));
        await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed'));
        click();
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(server.requests).toHaveLength(2);
      });
    });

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

      it('keepPrevious with new variables: the previous todo stays until the new one\'s response is complete, no pending', async () => {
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
        expect(log.sent).toEqual(['query TodoPageQuery (mount)', documentCache ? 'query TodoPageQuery (stale: parts)' : 'query TodoPageQuery (mount)']);
        first.release();
        log.stop();
      });

      it.runIf(documentCache)('a response in parts that answers a request sent before the answer on screen is dropped, every payload of it: nothing shows, the cache keeps the newer answer, mounting again sends nothing (QA11 #3)', async () => {
        reset();
        const server = createDeferServer();
        const refetched = gate();
        // The refetch's response, computed when asked (text "first"), arrives after the newer answer.
        server.late = (request) => (request === 1 ? refetched.promise : undefined);
        const client = server.client(composeExchanges([cacheExchange, afterCacheExchange()]));
        const log = requestLog(client);
        view.render(page(client));
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        const refetch = shown.refetch!().catch(() => {});
        await until(() => expect(server.requests).toHaveLength(2));
        // The mutation, and the query asked again after it: the newer answer.
        await shown.mutate!(renameTodo, 'renameTodo', { id: 't1', text: 'renamed' }, { refetch: ['Todo'] });
        await until(() => expect(server.requests.map((request) => request.operation)).toEqual(['TodoPageQuery', 'TodoPageQuery', 'RenameTodoMutation', 'TodoPageQuery']));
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
        await until(() => expect(log.lines.filter((line) => line.endsWith('[superseded]'))).toEqual(['query TodoPageQuery (refetch) [superseded]']));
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
      });

      it.runIf(documentCache)('the document cache keeps the first payload of a response another reader tore down: mounting asks once (stale, parts), never shows it as an answer', async () => {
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
      });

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
        const done = shown.refetch!();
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
              return h('p', null, `note ${todo.note}; errors ${bindings.errorsOf(data).map((error: { message: string; path?: unknown[] }) => `${error.message} at ${error.path?.join('.')}`).join(', ')}`);
            }, null),
          ),
        );
      }
      const notes = (client: unknown, partial: boolean) =>
        h(bindings.Provider, { value: client }, h(bindings.QueryBoundary, { pending: h('p', null, 'loading page'), fallback: (error: Error) => `page failed: ${error.message}` }, h(NotePage, { id: 't1', partial })));

      it.each(['incremental', 'legacy', 'event-stream'] as Format[])('a nullable field of a part that failed: its <Later> shows the fallback; with partial: true, the field is null and errorsOf lists it (%s)', async (format) => {
        const server = createDeferServer({ format });
        server.failNote = () => true;
        view.render(notes(clientOf(server), false));
        await until(() => expect(view.text()).toBe('first;failed: NotePageQuery failed at todo.note: the note of t1 failed'));
        view.unmount();
        const again = createDeferServer({ format });
        again.failNote = () => true;
        view.render(notes(clientOf(again), true));
        await until(() => expect(view.text()).toBe('first;note null; errors the note of t1 failed at todo.note'));
      });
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
        void feedShown!.loadMore();
        await until(() => expect(view.text()).toBe('first:hello;second:hiyo;'));
        expect(server.requests.map((request) => request.variables)).toEqual([{ offset: 0, limit: 1 }, { offset: 1, limit: 1 }]);
        expect(log.parts).toEqual([]);
        expect(log.sent).toEqual(['page TodoFeed_todoListPagesQuery (mount)', expect.stringMatching(/^page TodoFeed_todoListPagesQuery \(page\) after \d+$/)]);
        log.stop();
      });

      it('page one and a page loadMore() adds show their first payload, then each row\'s part: one request each', async () => {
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
        void feedShown!.loadMore();
        await until(() => expect(view.text()).toBe('first:hello;second:…;'));
        second.release();
        await until(() => expect(view.text()).toBe('first:hello;second:hiyo;'));
        expect(server.requests.map((request) => request.variables)).toEqual([{ offset: 0, limit: 1 }, { offset: 1, limit: 1 }]);
        expect(log.parts).toEqual([
          'page TodoFeed_todoListPagesQuery: first part', 'page TodoFeed_todoListPagesQuery: TodoFeed_Row_Comments at todoList.0', 'page TodoFeed_todoListPagesQuery: complete',
          'page TodoFeed_todoListPagesQuery: first part', 'page TodoFeed_todoListPagesQuery: TodoFeed_Row_Comments at todoList.0', 'page TodoFeed_todoListPagesQuery: complete',
        ]);
        expect(log.sent).toEqual(['page TodoFeed_todoListPagesQuery (mount)', expect.stringMatching(/^page TodoFeed_todoListPagesQuery \(page\) after \d+$/)]);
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
        const done = shown.refetch!();
        await until(() => expect(server.payloads[1]).toHaveLength(1));
        expect(view.text()).toBe('first:hello;+');
        refetched.release();
        await done;
        await until(() => expect(view.text()).toBe('renamed:new;+'));
        // Its first payload came before the rest (the stream is in order): never rendered.
        expect(shownTexts).not.toContain('renamed (no comments yet)');
      });

      it.each(['incremental', 'event-stream'] as Format[])('a row whose part failed shows its fallback, the rest stays; retry asks the page again (%s)', async (format) => {
        reset();
        const server = createDeferServer({ format });
        server.failComments = (request) => request === 0;
        const client = clientOf(server);
        const log = requestLog(client);
        view.render(feedPage(client));
        await until(() => expect(view.text()).toBe('first:failed: TodoFeed_todoListPagesQuery failed at todoList.0.comments: the comments of t1 failed;+'));
        click();
        await until(() => expect(view.text()).toBe('first:hello;+'));
        expect(server.requests).toHaveLength(2);
        expect(log.sent).toEqual(['page TodoFeed_todoListPagesQuery (mount)', 'page TodoFeed_todoListPagesQuery (refetch: retry)']);
        log.stop();
      });
    });

    describe('mutations and values no query handed out', () => {
      it('a subscription event that inserts into a list of a part still coming: the row shows with the part once it is in, and nothing is asked', async () => {
        reset();
        const server = createDeferServer();
        const comments = gate();
        server.hold = () => comments.promise;
        let sink: { next(value: unknown): void } | undefined;
        const transport = subscriptionExchange({ forwardSubscription: () => ({ subscribe: (observer: { next(value: unknown): void }) => ((sink = observer), { unsubscribe: () => {} }) }) });
        const client = new Client({ url: 'http://localhost/graphql', exchanges: [...(documentCache ? [cacheExchange] : []), transport, fetchExchange], fetch: server.fetch, preferGetMethod: false });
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
            insert: { into: { parent: { __typename: 'Todo', id: 't1' }, key: 'comments', type: 'Comment', args: { first: 20 } }, at: 'end' },
          });
          return null;
        }
        view.render(h(bindings.Provider, { value: client }, h(Listener, null), h(bindings.QueryBoundary, { pending: h('p', null, 'loading page'), fallback: (error: Error) => `page failed: ${error.message}` }, h(TodoPage, { id: 't1', options: { artifact: { ...todoPage, typenames: ['Comment', 'Todo', 'User'] } } }))));
        await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
        await until(() => expect(sink).toBeDefined());
        sink!.next({ data: { commentAdded: { __typename: 'Comment', body: 'live', id: 'c7' } } });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(view.text()).toBe('first;viewer me;Loading comments…');
        comments.release();
        await until(() => expect(view.text()).toBe('first;viewer me;hellolive'));
        expect(server.requests).toHaveLength(1);
      });

      it('a mutation between parts: neither its optimistic value nor its result writes the part\'s field; the part shows once it came, the mutation\'s text stays', async () => {
        reset();
        const server = createDeferServer();
        const comments = gate();
        // The first load's part waits, and the re-ask's (request 2, sent at once, see below); the mutation's (1) does not.
        server.hold = (request) => (request === 1 ? undefined : comments.promise);
        const client = clientOf(server);
        const log = requestLog(client);
        view.render(page(client));
        await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
        const done = shown.mutate!(renameTodo, 'renameTodo', { id: 't1', text: 'renamed' }, { optimistic: { id: 't1', text: 'renamed', comments: [{ id: 'c9', body: 'optimistic' }] } });
        await until(() => expect(view.text()).toBe('renamed;viewer me;Loading comments…'));
        await done;
        expect(view.text()).toBe('renamed;viewer me;Loading comments…');
        comments.release();
        await until(() => expect(view.text()).toBe('renamed;viewer me;hello'));
        // Neither the optimistic comments nor the mutation's ever rendered: the part's did, once it came.
        expect(shownTexts.filter((text) => text.startsWith('comments'))).toEqual(expect.arrayContaining(['comments hello']));
        expect(shownTexts.filter((text) => text.startsWith('comments') && text !== 'comments hello')).toEqual([]);
        // Once its first part showed, the page is a view: urql's document cache asks it again after
        // a mutation of its types (the result cannot patch a field the part has not brought yet), and
        // that answer shows once complete. It is sent as the mutation settles, beside the first load's
        // response still coming (ledger.ts, rule 2): whichever of the two answers last is from before the other.
        await until(() => expect(log.sent).toEqual([expect.stringMatching(/^query TodoPageQuery \(mount\)/), 'mutation renameTodo (call)', expect.stringMatching(/^query TodoPageQuery \(mutation: renameTodo\) after \d+/)]));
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
        await shown.mutate!(renameTodo, 'renameTodo', { id: 't1', text: 'renamed' }, { refetch: false });
        const before = server.requests.filter((request) => request.operation === 'TodoPageQuery').length;
        let settled = 'waiting';
        const done = shown.refetch!().then(() => (settled = 'resolved'), (error: Error) => (settled = `rejected: ${error.message}`));
        // urql forwards nothing of a key whose response still says more comes: the ledger forwards
        // it all the same, the response from before the write still coming (ledger.ts, rule 2).
        await until(() => expect(server.requests.filter((request) => request.operation === 'TodoPageQuery').length - before).toBe(1));
        await until(() => expect(settled).toBe('resolved'));
        await until(() => expect(view.text()).toBe('renamed;viewer me;hello'));
        expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'mutation renameTodo (call)', expect.stringMatching(/^query TodoPageQuery \(refetch\)/)]);
        comments.release();
        log.stop();
      });

      // A page whose render commits from the cache, its part in, while a mutation's result is on
      // its way: urql subscribes in an effect after the commit, and the result can land in
      // between. urql's document cache lets go of the page as it asks it again: it is asked once,
      // for the mutation, whether the result lands as the page commits or once it is subscribed.
      (documentCache ? it : it.skip)('a page with its part that commits while a mutation\'s result is on its way is asked once for it, before urql subscribes or after', async () => {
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
          const mutate = shown.mutate!;
          // Another page of the app: the cache keeps the page's result, both parts in.
          view.render(h(bindings.Provider, { value: client }, h('p', null, 'elsewhere')));
          await until(() => expect(view.text()).toBe('elsewhere'));
          const result = gate();
          const order: string[] = [];
          const sent = server.requests.length;
          server.late = (number) => (number === sent ? result.promise : undefined);
          log.clear();
          const done = mutate(renameTodo, 'renameTodo', { id: 't1', text: 'renamed' }).then(() => void order.push('answered'));
          await until(() => expect(server.requests).toHaveLength(sent + 1));
          view.render(
            h(bindings.Provider, { value: client }, h(bindings.QueryBoundary, { pending: h('p', null, 'loading page'), fallback: (error: Error) => `page failed: ${error.message}` }, h(TodoPage, { id: 't1' }), h(Gate, { window, release: result.release, order }))),
          );
          await done;
          await until(() => expect(order).toContain('effects'));
          await until(() => expect(view.text()).toBe('renamed;viewer me;hello'));
          await task();
          const outcome = { order, text: view.text(), asked: server.requests.slice(sent + 1).map((request) => request.operation), sent: log.sent.map((line) => line.replace(/ after \d+$/, '')) };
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
        expect(after).toEqual({ text: 'renamed;viewer me;hello', asked: ['TodoPageQuery'], sent: ['mutation renameTodo (call)', 'query TodoPageQuery (mutation: renameTodo)'] });
      });

      it('a value no query handed out (an inserted row, a fixture) renders through <Later> at once when it has the part\'s fields', async () => {
        reset();
        const todo = { id: 'new', comments: [{ id: 'c1', body: 'inserted' }] };
        view.render(h(bindings.Later, { pending: h(Pending, null), fallback: (error: Error) => `failed: ${error.message}`, $parts: [{ label: 'TodoPage_Comments', of: todo, has: [['comments', '*', 'body']] }] }, h(Comments, { todo })));
        await until(() => expect(view.text()).toBe('inserted'));
        expect(renders.pending).toBe(0);
      });
    });
  });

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
    const clientOf = (server: ReturnType<typeof createDeferServer>) => server.client(composeExchanges([graphcache(), afterCacheExchange()]));

    failedRefresh(clientOf);
    refetchAfterFailedPart(clientOf);
    cutBetweenParts(clientOf);

    it.each(['nothing', 'a row\'s part failed', 'the stream was cut before the parts'] as const)('another query writes the list in another order: the page follows each write (%s; QA11 #6)', async (what) => {
      reset();
      const server = createDeferServer();
      server.failComments = (request, todo) => what === 'a row\'s part failed' && request === 0 && todo === 't1';
      server.cutAfter = (request) => (what === 'the stream was cut before the parts' && request === 0 ? 1 : undefined);
      const client = clientOf(server);
      view.render(h(bindings.Provider, { value: client }, h(bindings.QueryBoundary, { pending: h('p', null, 'loading list'), fallback: (error: Error) => `list failed: ${error.message}` }, h(Todos, null))));
      const shows = {
        nothing: 'first:hello;second:hiyo;',
        'a row\'s part failed': 'first:failed: TodosPageQuery failed at todos.0.comments: the comments of t1 failed;second:hiyo;',
        'the stream was cut before the parts': 'first:failed: the part Todos_Row_Comments did not arrive;second:failed: the part Todos_Row_Comments did not arrive;',
      }[what];
      await until(() => expect(view.text()).toBe(shows));
      // Graphcache asks the page's query again after each write; urql held its key (its read says `hasNext`, lacking t1's part) and dropped every other ask.
      for (const top of ['second', 'first', 'second']) {
        server.todos.reverse();
        await client.query('query Order { todos { __typename id } }', {}, { requestPolicy: 'network-only' }).toPromise();
        await until(() => expect(view.text().startsWith(`${top}:`)).toBe(true));
      }
    });

    it('a <Later> showing a part\'s failure, then the Provider\'s client changes: the other client\'s data and part show; back, the first client\'s failure (QA11 #13)', async () => {
      reset();
      const serverA = createDeferServer();
      serverA.failComments = () => true;
      const serverB = createDeferServer();
      serverB.todos[0]!.text = 'firstB';
      serverB.todos[0]!.comments = [{ id: 'c1', body: 'helloB' }];
      const [clientA, clientB] = [clientOf(serverA), clientOf(serverB)];
      view.render(page(clientA));
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed'));
      view.render(page(clientB));
      await until(() => expect(view.text()).toBe('firstB;viewer me;helloB'));
      // Back: the first client's failure is its own (its cache holds it, or it asks again and fails again).
      view.render(page(clientA));
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed'));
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
      expect(log.parts).toEqual(['query TodoPageQuery: first part', 'query TodoPageQuery: TodoPage_Comments at todo', 'query TodoPageQuery: complete']);
      log.stop();
    });

    /** Another reader of the page's query: Graphcache reads it from its cache, lacking the part, as still coming. */
    const reader = (client: any) =>
      new Promise<() => void>((resolve) => {
        const subscription = client.query(toDocument(todoPage), { id: 't1' }).subscribe((result: { hasNext?: boolean; operation: { context: { meta?: { cacheOutcome?: string } } } }) => {
          if (result.operation.context.meta?.cacheOutcome === 'partial') queueMicrotask(() => resolve(() => subscription.unsubscribe()));
        });
      });

    it.each([false, true])('a part that failed: the fallback with its error; retry sends one request, which shows the part (another reader read the cache meanwhile: %s)', async (readMeanwhile) => {
      reset();
      const server = createDeferServer();
      server.failComments = (request) => request === 0;
      const again = gate();
      server.hold = (request) => (request === 1 ? again.promise : undefined);
      const client = clientOf(server);
      const log = requestLog(client);
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed'));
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
    });

    it.each([false, true])('a stream cut before the part: the fallback says it did not arrive; retry sends one request, which shows the part (another reader read the cache meanwhile: %s)', async (readMeanwhile) => {
      reset();
      const server = createDeferServer();
      server.cutAfter = (request) => (request === 0 ? 1 : undefined);
      const client = clientOf(server);
      const log = requestLog(client);
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;failed: the part TodoPage_Comments did not arrive'));
      const stop = readMeanwhile ? await reader(client) : undefined;
      expect(server.requests).toHaveLength(1);
      click();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(server.requests).toHaveLength(2);
      expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (refetch: retry)']);
      stop?.();
      log.stop();
    });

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
      await client.query('query Warm($id: ID!) { viewer { __typename id name } todo(id: $id) { __typename id text } }', { id: 't1' }).toPromise();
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
      await until(() => expect(view.text()).toBe('first:failed: TodoFeed_todoListPagesQuery failed at todoList.0.comments: the comments of t1 failed;+'));
      const stop = await new Promise<() => void>((resolve) => {
        const subscription = client.query(toDocument(todoFeed), { offset: 0, limit: 1 }).subscribe((result: { operation: { context: { meta?: { cacheOutcome?: string } } } }) => {
          if (result.operation.context.meta?.cacheOutcome === 'partial') queueMicrotask(() => resolve(() => subscription.unsubscribe()));
        });
      });
      click();
      await until(() => expect(view.text()).toBe('first:hello;+'));
      expect(server.requests).toHaveLength(2);
      expect(log.sent).toEqual(['page TodoFeed_todoListPagesQuery (mount)', 'page TodoFeed_todoListPagesQuery (refetch: retry)']);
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
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed'));
      view.render(h('p', null, 'away'));
      await until(() => expect(view.text()).toBe('away'));
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed'));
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
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed'));
      view.render(h('p', null, 'away'));
      await until(() => expect(view.text()).toBe('away'));
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed'));
      expect(server.requests).toHaveLength(1);
      let settled = 'waiting';
      void shown.refetch!().then(() => (settled = 'resolved'), (error: Error) => (settled = `rejected: ${error.message}`));
      await until(() => expect({ settled, requests: server.requests.length }).toEqual({ settled: 'resolved', requests: 2 }));
      expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (refetch)']);
      log.stop();
    };

    it('a part that failed, then the page left and mounted again: nothing sent; refetch() sends one request and settles', remounted);

    it('a part that failed, then the page left and mounted again: refetch() shows the part it brings', async () => {
      await remounted();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
    });
  });

  describe('the fixture client (mockClient)', () => {
    const table = schemaTable(SchemaModel.fromSDL(sdl)) as SchemaTable;
    const fixture = (comments: () => unknown) => ({
      query: {
        viewer: { id: 'u1', name: 'me' },
        todo: ({ id }: { id: string }) => ({ id, text: 'first', note: null, comments }),
      },
    });

    it('no new syntax: a part whose fields are promises comes once they settle, after the rest', async () => {
      reset();
      const comments = gate<{ id: string; body: string }[]>();
      const client = mockClientOf(table, fixture(() => comments.promise));
      const log = requestLog(client);
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
      comments.release([{ id: 'c1', body: 'hello' }]);
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(log.sent).toEqual(['query TodoPageQuery (mount)']);
      log.stop();
    });

    it('{ defer: false } never splits: the page shows when every field settled, <Later> never pending', async () => {
      reset();
      const comments = gate<{ id: string; body: string }[]>();
      view.render(page(mockClientOf(table, fixture(() => comments.promise), { defer: false })));
      await until(() => expect(view.text()).toBe('loading page'));
      comments.release([{ id: 'c1', body: 'hello' }]);
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(renders.pending).toBe(0);
    });

    it('a field that throws fails its part: its <Later> shows the fallback with the error, the rest stays', async () => {
      reset();
      view.render(page(mockClientOf(table, fixture(() => { throw new Error('no comments today'); }))));
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: no comments today'));
    });

    it("a part's retry asked alone is answered from the query's fixture: no fixture of the field it is asked by", async () => {
      reset();
      let fail = true;
      const client = mockClientOf(table, {
        query: {
          viewer: { id: 'u1', name: 'me' },
          // Only the query's own field: the retry's `todo(id:)` is answered as the query reaches the part's object.
          todo: ({ id }: { id: string }) => ({ id, text: 'first', note: null, comments: () => {
            if (fail) throw new Error('no comments today');
            return [{ id: 'c1', body: 'hello' }];
          } }),
        },
      });
      const log = requestLog(client);
      view.render(page(client, 't1', { artifact: todoPageAlone }));
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: no comments today'));
      fail = false;
      click();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPage_Comments_retry (part: TodoPage_Comments)']);
      log.stop();
    });
  });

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
        exchanges: cache === 'document cache' ? [cacheExchange, fetchExchange] : cache === 'Graphcache' ? [graphcache(), fetchExchange] : [fetchExchange],
      }).client;
    const failed = 'first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed';
    /** The retry's entry in the log has its answer. */
    const answered = (log: ReturnType<typeof requestLog>, count = 1) =>
      until(() => expect(log.filter((entry) => entry.reason === 'part' && entry.outcome !== undefined)).toHaveLength(count));

    it.each<Cached>(['document cache', 'Graphcache'])('asks the part alone, by its key, and shows it; the query is not asked again (%s)', async (cache) => {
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
      expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPage_Comments_retry (part: TodoPage_Comments)']);
      // The query's result holds the part now: mounted again, the page shows it from the cache.
      view.unmount();
      view.render(page(client, 't1', { artifact: todoPageAlone }));
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(server.requests).toHaveLength(2);
      log.stop();
    });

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

    it.each<Cached>(['document cache', 'Graphcache'])('a retry that fails again: the fallback shows its error, one request each time; the next retry shows the part (%s)', async (cache) => {
      reset();
      const server = createDeferServer();
      server.failComments = (request) => request <= 1;
      server.commentsFailure = (request, todo) => `the comments of ${todo} failed (${request})`;
      const client = connected(server, cache);
      const log = requestLog(client);
      view.render(page(client, 't1', { artifact: todoPageAlone }));
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed (0)'));
      click();
      await until(() => expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed (1)'));
      expect(server.requests).toHaveLength(2);
      click();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(log.sent).toEqual([
        'query TodoPageQuery (mount)', 'query TodoPage_Comments_retry (part: TodoPage_Comments)', 'query TodoPage_Comments_retry (part: TodoPage_Comments)',
      ]);
      log.stop();
    });

    it.each<Cached>(['document cache', 'Graphcache'])('answered after its reader left: the query keeps the part, and a page mounted again shows it asking nothing (%s)', async (cache) => {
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
    });

    it.each(['the retry first', 'the refetch first'] as const)("during a refetch(): given once the query's response ended, to its last result (%s)", async (order) => {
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
      const refetch = shown.refetch!();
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
      expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPage_Comments_retry (part: TodoPage_Comments)', 'query TodoPageQuery (refetch)']);
      log.stop();
    });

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
        const retrying = (error: Error, retry: () => void) => h('button', { onClick: retry }, `failed: ${error.message};`);
        return h(
          'article',
          null,
          `${todo.text};`,
          h(bindings.Later, { pending: 'comments…;', fallback: retrying, $parts: [{ label: 'Two_Comments', of: todo, has: [['comments', '*', 'body'], ['comments', '*', 'id']] }] }, h(Comments, { todo })),
          h(bindings.Later, { pending: 'note…;', fallback: retrying, $parts: [{ label: 'Two_Note', of: todo, has: [['note']] }] }, h(Note, { todo })),
        );
      }
      view.render(h(bindings.Provider, { value: client }, h(bindings.QueryBoundary, { pending: 'loading', fallback: (error: Error) => `page failed: ${error.message}` }, h(TwoAlone, { id: 't1' }))));
      await until(() => expect(view.text()).toBe(
        'first;failed: TwoPartsQuery failed at todo.comments: the comments of t1 failed;failed: TwoPartsQuery failed at todo.note: the note of t1 failed;',
      ));
      // The comments' retry is on its way when the note's is asked.
      click();
      await until(() => expect(view.text()).toBe('first;comments…;failed: TwoPartsQuery failed at todo.note: the note of t1 failed;'));
      click();
      await until(() => expect(view.text()).toBe('first;comments…;note n1;'));
      comments.release();
      await until(() => expect(view.text()).toBe('first;hellonote n1;'));
      expect(log.sent).toEqual(['query TwoPartsQuery (mount)', 'query Two_Comments_retry (part: Two_Comments)', 'query Two_Note_retry (part: Two_Note)']);
      log.stop();
    });
  });
}
