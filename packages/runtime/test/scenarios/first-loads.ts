/**
 * First loads under Suspense and failed loads: the request log shows one request, a remount or a reset
 * error boundary asks again (and nothing is asked while the error shows), a network policy mounts with
 * one request, and a failed refetch or `loadMore` keeps what is on screen. Run by `suite.ts`.
 */
import { Client, fetchExchange, mapExchange, type CombinedError } from '@urql/core';
import { expect } from 'vitest';
import { failureHoldsStarted, holdFailures } from '../../src/bindings.ts';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { lineOf, requestLog } from '../../src/testing.ts';
import { createServer, sleep, type Todo, until } from '../scenarios.ts';
import type { ScenariosSuite } from './suite.ts';

export function firstLoads(suite: ScenariosSuite): void {
  const { view, bindings, h, Suspense, Boundary, it, refetch, app, seen, Todos, Feed, PolicyFeed, List, start } = suite;
  const clients = [
    ['document cache', (server: ReturnType<typeof createServer>) => server.client()],
    ['Graphcache', (server: ReturnType<typeof createServer>) => server.client(graphcache())],
    ['without a cache', (server: ReturnType<typeof createServer>) => server.client(false)],
  ] as const;

  // A component that suspends on its first load starts its operation more than once (a
  // render that suspends starts over; tactiql reads the cache first): the log shows one
  // request, and marks each other entry for what it was. Without a cache too: a feed's page
  // one, which the render's request brought, hears of later answers instead of subscribing.
  for (const [cacheName, makeClient] of clients) {
    for (const [name, Component] of [
      ['offset feed', List],
      ['cursor feed', Feed],
      ['query', Todos],
    ] as const) {
      it(`${cacheName}, ${name}: the request log of a first load under Suspense shows one request`, async () => {
        const server = createServer();
        const client = makeClient(server);
        const log = requestLog(client);
        try {
          view.render(
            view.StrictMode
              ? h(view.StrictMode, null, app(client, h(Component, { limit: 2 })))
              : app(client, h(Component, { limit: 2 })),
          );
          await until(() => expect(view.text()).toBe(name === 'query' ? 't1,t2' : 't1,t2 +'));
          await sleep(30);
          expect(server.requests.length, log.lines.join('\n')).toBe(1);
          const kind = name === 'query' ? 'query' : 'page';
          expect(log.filter((entry) => entry.outcome === 'network').map(lineOf)).toEqual([
            expect.stringMatching(new RegExp(`^${kind} \\w+ \\(mount\\)$`)),
          ]);
          // Every other entry says what it was: no entry is left without an outcome.
          expect(log.filter((entry) => entry.outcome === undefined || entry.outcome === 'failed')).toEqual([]);
          expect(log.sent).toHaveLength(1);
        } finally {
          log.stop();
        }
      });
    }
  }

  // Without a cache, page one the render's request brought is not subscribed to (that would
  // send it again): what is asked for it later reaches it all the same.
  for (const strict of view.StrictMode ? [false, true] : [false]) {
    it(`without a cache${strict ? ', in StrictMode' : ''}: a feed's refetch reaches page one, and a remount asks once`, async () => {
      const server = createServer();
      const client = server.client(false);
      const tree = () => app(client, h(Feed, null));
      view.render(strict ? h(view.StrictMode, null, tree()) : tree());
      await until(() => expect(view.text()).toBe('t1,t2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
      await sleep(30);
      expect(server.requests.map(({ variables }) => variables.after)).toEqual([null, 't2']);
      server.revise('!');
      await refetch(seen.feed);
      await until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4! +'));
      expect(server.requests.map(({ variables }) => variables.after)).toEqual([null, 't2', null, 't2']);
      view.unmount();
      server.requests.length = 0;
      server.revise('?');
      view.render(strict ? h(view.StrictMode, null, tree()) : tree());
      await until(() => expect(view.text()).toBe('t1?,t2? +'));
      await sleep(30);
      expect(server.requests).toHaveLength(1);
    });
  }

  // An error boundary that is reset, or a remount, is how an app recovers from a failed
  // first load: it must ask again, not show the old error.
  for (const [cacheName, makeClient] of clients) {
    for (const [name, Component] of [
      ['offset feed', List],
      ['cursor feed', Feed],
      ['query', Todos],
    ] as const) {
      it(`${cacheName}, ${name}: a remount after a failed first load asks again`, async () => {
        const server = createServer();
        const client = makeClient(server);
        server.fail = 1;
        // A failure is held for the renders of its moment (React may render again after
        // yielding); a remount after that asks again. Not held here once its hold has
        // started (a task after the render pass that got it).
        holdFailures(-1);
        view.render(app(client, h(Component, { limit: 2 })));
        await until(() => expect(view.text()).toContain('The server is down'));
        await failureHoldsStarted();
        view.unmount();
        view.render(app(client, h(Component, { limit: 2 })));
        await until(() => expect(view.text()).toBe(name === 'query' ? 't1,t2' : 't1,t2 +'));
        await sleep(50);
        expect(view.text()).toBe(name === 'query' ? 't1,t2' : 't1,t2 +');
        expect(server.failedResponses).toBe(1);
      });
    }
  }

  // A hand-written error boundary reset by the user asks again at once, however soon: a
  // failure is held only for the renders of its moment, not for a while.
  for (const [cacheName, makeClient] of clients) {
    for (const [name, Component] of [
      ['offset feed', List],
      ['cursor feed', Feed],
      ['query', Todos],
    ] as const) {
      for (const network of [false, true]) {
        const failure = network ? 'network error' : 'GraphQL error';
        it(`${cacheName}, ${name}: a hand-written boundary reset after a ${failure} asks again, and nothing is asked while the error shows`, async () => {
          const server = createServer();
          server.network = network;
          const client = makeClient(server);
          // Whatever releases the failure, it is not the time.
          holdFailures(60_000);
          server.fail = Infinity;
          view.render(app(client, h(Component, { limit: 2 })));
          await until(() => expect(view.text()).toContain('The server is down'));
          let asked = server.requests.length;
          await sleep(50);
          expect(server.requests.length).toBe(asked);
          // Still offline: the reset asks, and shows the new failure.
          view.reset();
          await until(() => expect(server.requests.length).toBeGreaterThan(asked));
          await until(() => expect(view.text()).toContain('The server is down'));
          asked = server.requests.length;
          await sleep(50);
          expect(server.requests.length).toBe(asked);
          server.fail = 0;
          view.reset();
          const expected = name === 'query' ? 't1,t2' : 't1,t2 +';
          await until(() => expect(view.text()).toBe(expected));
          await sleep(30);
          expect(view.text()).toBe(expected);
        });
      }
    }
  }

  it('a failed first load under a boundary with a sibling whose Suspense resolves later is asked again only after the reset', async () => {
    const server = createServer();
    const client = server.client();
    holdFailures(60_000);
    server.failIf = (variables) => variables.limit === 1;
    server.delay = (_, variables) => (variables.limit === 2 ? 40 : 5);
    const sibling = (limit: number) =>
      h(Suspense, { key: limit, fallback: h('span', null, `loading ${limit}`) }, h(Todos, { limit }));
    view.render(h(bindings.Provider, { value: client }, h(Boundary, null, h('section', null, sibling(1), sibling(2)))));
    await until(() => expect(view.text()).toContain('The server is down'));
    await sleep(80);
    expect(view.text()).toContain('The server is down');
    const limits = () => server.requests.map(({ variables }) => variables.limit).filter((limit) => limit === 1);
    expect(limits()).toHaveLength(1);
    server.failIf = () => false;
    view.reset();
    await until(() => expect(view.text()).toBe('t1t1,t2'));
    expect(limits()).toHaveLength(2);
  });

  // Two boundaries: a cold navbar query, and a route query that fails while siblings commit
  // (the navbar's Suspense resolving, a ticking clock). A failed first load is held until
  // the user acts (a reset, a retry): no other component's render or commit asks again.
  for (const [cacheName, makeClient] of clients.slice(0, 2))
    for (const kind of ['hand-written', 'QueryBoundary'] as const) {
      for (const navbarDelay of [1, 9, 40]) {
        it(`${cacheName}: a failed first load is asked again only after a ${kind} reset while siblings commit (navbar answers in ${navbarDelay} ms)`, async () => {
          const server = createServer();
          const client = makeClient(server);
          holdFailures(60_000);
          server.failIf = (variables) => variables.limit === 2;
          server.delay = (_, variables) => (variables.limit === 1 ? navbarDelay : 8);
          let tick: ((value: number) => void) | undefined;
          function Clock() {
            const [now, setNow] = view.hooks!.useState(0);
            tick = setNow;
            return h('i', null, now < 0 ? 'never' : '');
          }
          let ticks = 0;
          const clock = setInterval(() => tick?.(++ticks), 1);
          const QueryBoundary = (bindings as unknown as { QueryBoundary: unknown }).QueryBoundary;
          const boundary = (child: unknown) =>
            kind === 'QueryBoundary'
              ? h(
                  QueryBoundary,
                  {
                    pending: h('span', null, 'loading'),
                    fallback: (error: Error, retry: () => void) =>
                      h('p', null, h('button', { 'data-reset': '', onClick: retry }, `error: ${error.message}`)),
                  },
                  child,
                )
              : h(Boundary, null, h(Suspense, { fallback: h('span', null, 'loading') }, child));
          try {
            view.render(
              h(
                bindings.Provider,
                { value: client },
                h(
                  Suspense,
                  { fallback: h('span', null, 'app') },
                  h('div', null, h(Clock, null), boundary(h(Todos, { limit: 1 })), boundary(h(Todos, { limit: 2 }))),
                ),
              ),
            );
            await until(() => expect(view.text()).toContain('The server is down'));
            await until(() => expect(view.text()).toContain('t1'));
            await sleep(60);
            const route = () => server.requests.filter(({ variables }) => variables.limit === 2);
            expect(route()).toHaveLength(1);
            expect(view.text()).toContain('The server is down');
            server.failIf = () => false;
            view.reset();
            await until(() => expect(view.text()).toBe('t1t1,t2'));
            expect(route()).toHaveLength(2);
          } finally {
            clearInterval(clock);
          }
        });
      }
    }

  // Two readers of one failing request under two boundaries: the first boundary showing the
  // failure (a commit) does not let it go for the second reader rendering after it.
  for (const [cacheName, makeClient] of clients.slice(0, 2))
    for (const kind of ['hand-written', 'QueryBoundary'] as const) {
      it(`${cacheName}: a failed first load read under two ${kind} boundaries is asked once, and again only after a reset`, async () => {
        const server = createServer();
        const client = makeClient(server);
        holdFailures(60_000);
        server.failIf = (variables) => variables.limit === 2;
        const QueryBoundary = (bindings as unknown as { QueryBoundary: unknown }).QueryBoundary;
        const boundary = (child: unknown) =>
          kind === 'QueryBoundary'
            ? h(
                QueryBoundary,
                {
                  pending: h('span', null, 'loading'),
                  fallback: (error: Error, retry: () => void) =>
                    h('p', null, h('button', { 'data-reset': '', onClick: retry }, `error: ${error.message}`)),
                },
                child,
              )
            : h(Boundary, null, h(Suspense, { fallback: h('span', null, 'loading') }, child));
        view.render(
          h(
            bindings.Provider,
            { value: client },
            h(
              'div',
              null,
              boundary(h(Todos, { limit: 1 })),
              boundary(h(Todos, { limit: 2 })),
              boundary(h(Todos, { limit: 2 })),
            ),
          ),
        );
        await until(() =>
          expect(view.text()).toBe(
            't1error: TodosQuery failed: The server is downerror: TodosQuery failed: The server is down',
          ),
        );
        await sleep(50);
        const route = () => server.requests.filter(({ variables }) => variables.limit === 2);
        expect(route()).toHaveLength(1);
        server.failIf = () => false;
        view.reset();
        await until(() => expect(view.text()).toBe('t1t1,t2error: TodosQuery failed: The server is down'));
        expect(route()).toHaveLength(2);
      });
    }

  // A mount with a network policy (after another query committed on the client: before, the
  // first render reads the cache, see Hydration) sends its request once: the mount uses the
  // result the suspended render waited for.
  for (const [cacheName, makeClient] of clients.slice(0, 2)) {
    for (const policy of ['network-only', 'cache-and-network'] as const) {
      for (const strict of view.StrictMode ? [false, true] : [false]) {
        it(`${cacheName}: a ${policy} query and feed mount with one request each${strict ? ', in StrictMode' : ''}`, async () => {
          const server = createServer();
          const client = makeClient(server);
          const wrap = (tree: unknown) => (strict ? h(view.StrictMode, null, tree) : tree);
          view.render(wrap(app(client, h(Todos, { limit: 1 }))));
          await until(() => expect(view.text()).toBe('t1'));
          view.render(wrap(app(client, h('div', null, h(Todos, { limit: 3, policy }), h(PolicyFeed, { policy })))));
          await until(() => expect(view.text()).toBe('t1,t2,t3t1,t2 +'));
          await sleep(60);
          expect(server.requests.filter(({ variables }) => variables.limit === 3)).toHaveLength(1);
          expect(server.requests.filter(({ operation }) => operation === 'Feed_feedPagesQuery')).toHaveLength(1);
          expect(view.text()).toBe('t1,t2,t3t1,t2 +');
          // A remount follows the policy: it asks again.
          view.render(wrap(app(client, h(Todos, { limit: 1 }))));
          await until(() => expect(view.text()).toBe('t1'));
          view.render(wrap(app(client, h(Todos, { limit: 3, policy }))));
          await until(() => expect(server.requests.filter(({ variables }) => variables.limit === 3)).toHaveLength(2));
          await sleep(30);
          expect(server.requests.filter(({ variables }) => variables.limit === 3)).toHaveLength(2);
        });
      }
    }
  }

  it('a loadMore queued behind a replacement page that fails settles, and the next loadMore asks again', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    // The refetched first page ends at t1 now: the second page is replaced by one after t1.
    server.todos.unshift({ id: 't0', text: 't0' });
    server.delay = (_, vars) => (vars.after === 't1' ? 60 : 5);
    server.failIf = (vars) => vars.after === 't1';
    const refreshing = refetch(seen.feed).then(
      () => 'ok',
      () => 'failed',
    );
    await until(() => expect(server.requests.some(({ variables }) => variables.after === 't1')).toBe(true));
    const more = seen.feed!.loadMore();
    expect(await refreshing).toBe('failed');
    expect(await more.then(() => 'settled')).toBe('settled');
    server.failIf = () => false;
    const retry = seen.feed!.loadMore();
    expect(await retry.then(() => 'settled')).toBe('settled');
    await until(() => expect(view.text()).toBe('t0,t1,t2,t3 +'));
    expect(seen.feed!.loading).toBe(false);
    expect(server.requests.filter(({ variables }) => variables.after === 't1')).toHaveLength(2);
  });

  if (view.transition)
    it('a failed refetch of a query on screen while a transition renders other variables rejects and keeps the data', async () => {
      const server = createServer();
      const client = server.client();
      const held = new Promise<void>(() => {});
      function Sibling({ hold }: { hold: boolean }) {
        if (hold) throw held;
        return null;
      }
      const tree = (limit: number, hold = false) =>
        app(client, [h(Todos, { key: 'query', limit }), h(Sibling, { key: 'sibling', hold })]);
      view.render(tree(2));
      await until(() => expect(view.text()).toBe('t1,t2'));
      const committed = seen.query;
      view.transition!(() => view.render(tree(3, true)));
      await until(() => expect((seen.query as { todos: Todo[] }).todos).toHaveLength(3));
      expect(view.text()).toBe('t1,t2');
      server.failIf = (vars) => vars.limit === 2;
      server.requests.length = 0;
      const result = await refetch(committed).then(
        () => 'resolved',
        (error: CombinedError) => error.name,
      );
      await sleep(60);
      expect({ result, text: view.text(), requests: server.requests.map(({ variables }) => variables.limit) }).toEqual({
        result: 'QueryError',
        text: 't1,t2',
        requests: [2],
      });
    });

  it('refetch(feed) rejects on a result with an error even when it carries the data object the page has', async () => {
    const server = createServer();
    let last: unknown;
    // An exchange that answers a failure with the data it handed out last, the same object.
    const sameData = mapExchange({
      onResult(result) {
        if (result.operation.kind !== 'query') return result;
        if (result.error) return { ...result, data: last };
        last = result.data;
        return result;
      },
    });
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [sameData, fetchExchange],
      fetch: server.fetch,
      preferGetMethod: false,
    });
    // Refetched as soon as the page is on screen; in Preact before its effects ran (held to a
    // frame that never comes): a failure that carries the page's data rejects either way.
    const frames = view.frames?.();
    view.render(app(client, h(Feed, null)));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.fail = 1;
    const refreshed = refetch(seen.feed).then(
      () => 'resolved',
      () => 'rejected',
    );
    expect(await refreshed).toBe('rejected');
    expect(view.text()).toBe('t1,t2 +');
    frames?.release();
  });
}
