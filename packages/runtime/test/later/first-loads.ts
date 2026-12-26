/**
 * Behind one cache (the document cache or none): a first load in parts, the development guard, a part
 * that does not arrive, the Provider's client changing under a part's failure, and a `<Later>` whose part
 * tells nothing by its fields (`has: []`). Run by `suite.ts`, once for each cache.
 */
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { persistedExchange } from '@urql/exchange-persisted';
import { describe, expect, it } from 'vitest';
import { persistedHash, type OperationArtifact } from '../../src/index.ts';
import { requestLog } from '../../src/testing.ts';
import { createDeferServer, gate, type Format } from '../incremental.ts';
import { CACHES, task, todoPage } from '../later.ts';
import { until } from '../scenarios.ts';
import type { LaterSuite } from './suite.ts';

export function firstLoads(
  suite: LaterSuite,
  cache: (typeof CACHES)[number],
  clientOf: (server: ReturnType<typeof createDeferServer>) => Client,
  documentCache: boolean,
): void {
  const { view, bindings, lazy, h, renders, reset, Pending, Comments, page, click } = suite;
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
        const query =
          body.query ?? (body.extensions?.persistedQuery?.sha256Hash === todoPage.id ? todoPage.document : undefined);
        return serve(input, { ...init, body: JSON.stringify({ ...body, query }) });
      }) as typeof globalThis.fetch;
      // A stripped document is built for production only (see `toDocument`).
      const environment = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        const stripped: OperationArtifact = { ...todoPage, document: undefined };
        const persist = persistedExchange({
          generateHash: persistedHash as never,
          preferGetForPersistedQueries: false,
        });
        const client = new Client({
          url: 'http://localhost/graphql',
          exchanges: [...(documentCache ? [cacheExchange] : []), persist, fetchExchange],
          fetch,
          preferGetMethod: false,
        });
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
          h(
            bindings.Later,
            {
              pending: h(Pending, null),
              fallback: (error: Error) => `failed: ${error.message}`,
              $parts: [
                {
                  label: 'TodoPage_Comments',
                  of: todo,
                  has: [
                    ['comments', '*', 'body'],
                    ['comments', '*', 'id'],
                  ],
                },
              ],
            },
            h(LazyComments, { todo }),
          ),
        );
      }
      view.render(
        h(
          bindings.Provider,
          { value: clientOf(server) },
          h(
            bindings.QueryBoundary,
            { pending: 'loading page', fallback: (error: Error) => `page failed: ${error.message}` },
            h(LazyPage, null),
          ),
        ),
      );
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

    it.runIf(!!view.StrictMode)(
      'StrictMode: a first load in parts is one request, and shows pending, then the part (QA11 L9)',
      async () => {
        reset();
        const server = createDeferServer();
        const comments = gate();
        server.hold = () => comments.promise;
        view.render(h(view.StrictMode, null, page(clientOf(server))));
        await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
        comments.release();
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(server.requests.length, JSON.stringify(server.aborted)).toBe(1);
      },
    );
    it.each(['incremental', 'legacy', 'event-stream'] as Format[])(
      'shows the first part, then the comments: one request, siblings off the path render once (%s)',
      async (format) => {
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
        expect(log.parts).toEqual([
          'query TodoPageQuery: first part',
          'query TodoPageQuery: TodoPage_Comments at todo',
          'query TodoPageQuery: complete',
        ]);
        expect(log.find((entry) => entry.outcome === 'network')!.parts).toEqual([
          { label: 'TodoPage_Comments', path: ['todo'], outcome: 'arrived' },
        ]);
        log.stop();
      },
    );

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
    it("a read of a part's field outside <Later> before the part came: says the part has not come, not that the operation does not select it", async () => {
      reset();
      const server = createDeferServer();
      const comments = gate();
      server.hold = () => comments.promise;
      function Peek({ id }: { id: string }) {
        const data = bindings.startQuery(todoPage, { id });
        return h('p', null, `${data.todo.comments.length} comments`);
      }
      view.render(
        h(
          bindings.Provider,
          { value: clientOf(server) },
          h(
            bindings.QueryBoundary,
            { pending: h('p', null, 'loading page'), fallback: (error: Error) => `page failed: ${error.message}` },
            h(Peek, { id: 't1' }),
          ),
        ),
      );
      await until(() => expect(view.text()).toContain('page failed'));
      expect(view.text()).toBe(
        'page failed: tactiql: "comments" was read from the data of TodoPageQuery at todo before it came: it arrives with the part TodoPage_Comments, ' +
          'which has not come yet. Read it in a component rendered inside <Later>, which renders it once the part is in.',
      );
      comments.release();
    });
  });

  describe('a part that does not arrive', () => {
    it.each(['incremental', 'legacy', 'event-stream'] as Format[])(
      'fails: its <Later> shows the fallback with the error, the rest stays; retry asks again and shows it when complete (%s)',
      async (format) => {
        reset();
        const server = createDeferServer({ format });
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
        click();
        // Asked again: what is on screen stays, and the part shows once the response is complete.
        await until(() => expect(server.requests).toHaveLength(2));
        expect(view.text()).toBe('first;viewer me;Loading comments…');
        again.release();
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (refetch: retry)']);
        expect(log.parts).toEqual([
          'query TodoPageQuery: first part',
          'query TodoPageQuery: TodoPage_Comments at todo failed',
          'query TodoPageQuery: complete',
          'query TodoPageQuery: first part',
          'query TodoPageQuery: TodoPage_Comments at todo',
          'query TodoPageQuery: complete',
        ]);
        log.stop();
      },
    );

    it.each(['incremental', 'event-stream'] as Format[])(
      'the response ends without it (the stream is cut): the fallback says the part did not arrive (%s)',
      async (format) => {
        reset();
        const server = createDeferServer({ format });
        server.cutAfter = (request) => (request === 0 ? 1 : undefined);
        const client = clientOf(server);
        const log = requestLog(client);
        view.render(page(client));
        await until(() =>
          expect(view.text()).toBe('first;viewer me;failed: the part TodoPage_Comments did not arrive'),
        );
        click();
        await until(() => expect(view.text()).toBe('first;viewer me;hello'));
        expect(server.requests).toHaveLength(2);
        expect(log.sent).toEqual(['query TodoPageQuery (mount)', 'query TodoPageQuery (refetch: retry)']);
        expect(log.parts).toEqual([
          'query TodoPageQuery: first part',
          'query TodoPageQuery: ended without TodoPage_Comments at todo',
          'query TodoPageQuery: first part',
          'query TodoPageQuery: TodoPage_Comments at todo',
          'query TodoPageQuery: complete',
        ]);
        log.stop();
      },
    );
  });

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
      await until(() =>
        expect(view.text()).toBe(
          'first;viewer me;failed: TodoPageQuery failed at todo.comments: the comments of t1 failed',
        ),
      );
      click();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(server.requests).toHaveLength(2);
    });
  });
}
