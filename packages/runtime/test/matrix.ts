/**
 * The runtime's policies under each cache setup a client can have: urql's document cache,
 * Graphcache and no cache exchange. Strict and partial first loads, failures held until the
 * boundary shows them, `keepPrevious`, `isStale`/`errorsOf`/`refetch` on what a definition
 * returned, hydration, polling, `api.watch`, `useAction`, and how many requests each takes.
 * The same scenarios run in React and Preact (`react-matrix.test.ts`, `preact-matrix.test.ts`).
 */
import { Client, cacheExchange, createRequest, fetchExchange, ssrExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { pipe, subscribe } from 'wonka';
import { afterCacheExchange, connect, toDocument, type OperationArtifact } from '../src/index.ts';
import { type View, gate, quiet, until } from './scenarios.ts';
import { failureHoldsStarted, holdFailures } from '../src/bindings.ts';
import { requestLog } from '../src/testing.ts';

const query: OperationArtifact = {
  kind: 'query',
  id: 'review-query',
  name: 'ReviewQuery',
  document: `query ReviewQuery($id: ID!) { user_12345678: user(id: $id) { __typename id ...ReviewFields } }
    fragment ReviewFields on User { name nick pets { __typename id label } }`,
};
const secondQuery: OperationArtifact = {
  ...query,
  name: 'SecondReviewQuery',
  id: 'second-review-query',
  document: query.document!.replace('query ReviewQuery', 'query SecondReviewQuery'),
};
const skipQuery: OperationArtifact = {
  ...query,
  id: 'review-skip',
  name: 'ReviewSkip',
  document: query
    .document!.replace('query ReviewQuery($id: ID!)', 'query ReviewSkip($id: ID!, $show: Boolean!)')
    .replace('user(id: $id)', 'user(id: $id) @include(if: $show)'),
  skip: { root: 'Query', unless: [['show']] },
  guards: ['show'],
};
const feedQuery: OperationArtifact = {
  ...query,
  name: 'ReviewFeedQuery',
  id: 'review-feed',
  document: query.document!.replace('query ReviewQuery', 'query ReviewFeedQuery'),
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const healthy = (id: string, nick: string | null = 'ok') => ({
  data: {
    user_12345678: {
      __typename: 'User',
      id,
      name: id,
      nick,
      pets: [{ __typename: 'Pet', id: 'pet-' + id, label: 'pet' }],
    },
  },
});
const partial = (id: string) => ({
  ...healthy(id, null),
  errors: [{ message: 'bad nick', path: ['user_12345678', 'nick'] }],
});
const networkError = () => {
  throw new Error('offline');
};

export function matrixScenarios(view: View, bindings: any) {
  const { h, StrictMode, transition } = view;
  afterEach(() => (view.unmount(), holdFailures(1000)));

  // A test of `connect(client)` alone renders nothing: it runs once, with the Preact scenarios.
  const apiOnly = view.react ? () => {} : it;

  describe.each(['document', 'graphcache', 'none'])('%s cache', (cache) => {
    function server(cachePolicy?: any, ssr?: any) {
      const requests: string[] = [];
      /** Requests the server answered (or failed). */
      const answered = { count: 0 };
      const operations: string[] = [];
      const responses: Record<string, (id: string) => unknown | Promise<unknown>> = {};
      // The app's own client: afterCacheExchange() right after the cache, as one with Graphcache takes it.
      const exchanges =
        cache === 'document'
          ? [cacheExchange, afterCacheExchange()]
          : cache === 'graphcache'
            ? [graphcache({}), afterCacheExchange()]
            : [];
      const client = new Client({
        url: 'http://localhost/graphql',
        preferGetMethod: false,
        exchanges: [...exchanges, ...(ssr ? [ssr] : []), fetchExchange],
        requestPolicy: cachePolicy,
        async fetch(_url, init) {
          const body = JSON.parse(String(init?.body));
          const id = body.variables.id;
          requests.push(id);
          operations.push(body.operationName);
          await wait(12);
          try {
            const result = await (responses[id] ?? healthy)(id);
            return new Response(JSON.stringify(result), { headers: { 'Content-Type': 'application/json' } });
          } finally {
            answered.count++;
          }
        },
      });
      return { requests, answered, operations, responses, client };
    }
    let retry: () => void;
    let last: any;
    function Screen({ id, options, artifact = query }: any) {
      last = bindings.startQuery(artifact, { id }, options);
      return h(
        'span',
        null,
        `${last.user_12345678?.name}:${last.user_12345678?.nick}:${bindings
          .errorsOf(last)
          .map((e: any) => e.path?.join('.'))
          .join(',')}:${bindings.isStale(last)}`,
      );
    }
    function Feed({ id, options }: any) {
      last = bindings.startPages(
        feedQuery,
        () => [{ id }, null],
        (result: any) => result.user_12345678,
        () => null,
        options,
      );
      return h(
        'span',
        null,
        `${last.pages[0]?.name}:${last.pages[0]?.nick}:${bindings
          .errorsOf(last)
          .map((e: any) => e.path?.join('.'))
          .join(',')}:${bindings.isStale(last)}`,
      );
    }
    const bounded = (client: Client, child: unknown, strict = false) => {
      const app = h(
        bindings.Provider,
        { value: client },
        h(bindings.QueryBoundary, {
          pending: 'loading',
          fallback(error: Error, reload: () => void) {
            retry = reload;
            return error.name + ' ' + error.message;
          },
          children: child,
        }),
      );
      return strict && StrictMode ? h(StrictMode, null, app) : app;
    };

    it('first partial rejects under QueryBoundary and retry happens once', async () => {
      const { client, responses, requests } = server();
      responses.A = partial;
      view.render(bounded(client, h(Screen, { id: 'A' }), true));
      await until(() => expect(view.text()).toContain('QueryError ReviewQuery failed at user.nick: bad nick'));
      expect(requests).toEqual(['A']);
      // The retry's answer is held until the test has looked: one request, the boundary pending.
      const held = gate();
      responses.A = async (id) => (await held.promise, partial(id));
      retry!();
      await until(() => expect(requests).toEqual(['A', 'A']));
      expect(view.text()).toBe('loading');
      held.release();
      await until(() => expect(view.text()).toContain('QueryError ReviewQuery failed at user.nick: bad nick'));
      // Nothing more comes: the failure is the retry's answer, not a reason to ask again.
      await quiet();
      expect(requests).toEqual(['A', 'A']);
      responses.A = healthy;
      retry!();
      await until(() => expect(view.text()).toBe('A:ok::false'));
    });

    it.each([false, true])('a fresh null-bubbled response carries the list path (partial=%s)', async (allowPartial) => {
      const { client, responses, requests } = server();
      // The answer waits for the test: the screen loads first, whatever the machine's load.
      let answer!: () => void;
      const answered = new Promise<void>((resolve) => (answer = resolve));
      responses.A = async () => (
        await answered,
        {
          data: { user_12345678: null },
          errors: [{ message: 'bad label', path: ['user_12345678', 'pets', 0, 'label'] }],
        }
      );
      view.render(bounded(client, h(Screen, { id: 'A', options: { partial: allowPartial } })));
      await until(() => expect(requests).toEqual(['A']));
      answer();
      const expected = allowPartial
        ? 'undefined:undefined:user.pets.0.label:false'
        : 'QueryError ReviewQuery failed at user.pets.0.label: bad label';
      await until(() => expect(view.text()).toBe(expected));
      // Asked once: the null-bubbled answer is the query's result, not a reason to ask again.
      expect(requests).toEqual(['A']);
    });

    it('a Graphcache null-bubbled error survives a second mount with partial enabled', async () => {
      if (cache !== 'graphcache') return;
      const { client, responses } = server();
      responses.A = () => ({
        data: { user_12345678: null },
        errors: [{ message: 'bad label', path: ['user_12345678', 'pets', 0, 'label'] }],
      });
      view.render(bounded(client, h(Screen, { id: 'A' })));
      try {
        await until(
          () => expect(view.text()).toContain('QueryError ReviewQuery failed at user.pets.0.label: bad label'),
          600,
        );
      } catch {
        if (StrictMode) throw new Error('React first-mount control did not reach the error boundary');
      }
      view.unmount();
      view.render(bounded(client, h(Screen, { id: 'A', options: { partial: true } })));
      await until(() => expect(view.text()).toBe('undefined:undefined:user.pets.0.label:false'));
    });

    apiOnly('api.fetch rejects partial data and api.watch reports errors', async () => {
      const { client, responses } = server();
      responses.A = partial;
      const api = connect(client);
      const def = {
        artifact: query,
        arity: 1,
        variables: (id: string) => [{ id }, id],
        read: (root: any) => root.user_12345678,
      };
      await expect(api.fetch(def as never, 'A' as never)).rejects.toThrow('bad nick');
      const states: any[] = [];
      const stop = api.watch(def as never, 'A' as never, (state: unknown) => states.push(state));
      await until(() => expect(states.at(-1)?.error?.message).toContain('bad nick'));
      stop();
    });

    it('partial query clears fragment errors on successful refetch', async () => {
      const { client, responses } = server();
      responses.A = partial;
      view.render(bounded(client, h(Screen, { id: 'A', options: { partial: true } })));
      await until(() => expect(view.text()).toBe('A:null:user.nick:false'));
      responses.A = (id) => healthy(id, null);
      await bindings.refetch(last);
      await until(() => expect(view.text()).toBe('A:null::false'));
    });

    it('partial feed clears fragment errors when identical data refetches cleanly', async () => {
      const { client, responses } = server();
      responses.A = partial;
      view.render(bounded(client, h(Feed, { id: 'A', options: { partial: true } })));
      await until(() => expect(view.text()).toBe('A:null:user.nick:false'));
      expect(last.hasMore).toBe(false);
      await last.loadMore();
      responses.A = (id) => healthy(id, null);
      await bindings.refetch(last);
      await until(() => expect(view.text()).toBe('A:null::false'));
    });

    it('a failed refresh rejects and keeps data', async () => {
      const { client, responses } = server();
      view.render(bounded(client, h(Screen, { id: 'A' })));
      await until(() => expect(view.text()).toBe('A:ok::false'));
      responses.A = partial;
      await expect(bindings.refetch(last)).rejects.toThrow('bad nick');
      expect(view.text()).toBe('A:ok::false');
    });

    it('a response with neither data nor errors fails: a first load reaches the boundary, a refresh rejects and keeps data', async () => {
      const { client, responses, requests } = server();
      responses.A = () => ({ data: null });
      view.render(bounded(client, h(Screen, { id: 'A' })));
      await until(() =>
        expect(view.text()).toBe('QueryError ReviewQuery failed: The response has neither data nor errors.'),
      );
      responses.A = healthy;
      retry!();
      await until(() => expect(view.text()).toBe('A:ok::false'));
      responses.A = () => ({ data: null });
      await expect(bindings.refetch(last)).rejects.toThrow('neither data nor errors');
      expect(view.text()).toBe('A:ok::false');
      expect(requests).toEqual(['A', 'A', 'A']);
    });

    it('a feed whose refresh answers neither data nor errors rejects and keeps its pages', async () => {
      const { client, responses } = server();
      view.render(bounded(client, h(Feed, { id: 'A' })));
      await until(() => expect(view.text()).toBe('A:ok::false'));
      responses.A = () => ({ data: null });
      await expect(bindings.refetch(last)).rejects.toThrow('neither data nor errors');
      expect(view.text()).toBe('A:ok::false');
    });

    it('two queries and nested boundaries do not retry an unrelated failure', async () => {
      const { client, responses, requests } = server();
      responses.A = networkError;
      responses.B = networkError;
      let retryInner: () => void;
      const Inner = () =>
        h(bindings.QueryBoundary, {
          pending: 'inner loading',
          fallback: (error: Error, next: () => void) => {
            retryInner = next;
            return 'inner error';
          },
          children: h(Screen, { id: 'B', artifact: secondQuery }),
        });
      const Outer = () =>
        h(bindings.QueryBoundary, {
          pending: 'left loading',
          fallback: () => 'left error',
          children: h(Screen, { id: 'A' }),
        });
      view.render(bounded(client, [h(Outer, { key: 'a' }), h(Inner, { key: 'b' })]));
      await until(() => expect(view.text()).toBe('left errorinner error'));
      responses.B = healthy;
      retryInner!();
      await until(() => expect(view.text()).toBe('left errorB:ok::false'));
      expect(requests.filter((id) => id === 'A')).toEqual(['A']);
    });

    it('variable change failure surfaces after a stale render', async () => {
      const { client, responses, requests } = server();
      responses.B = networkError;
      const tree = (id: string) => bounded(client, h(Screen, { id, options: { keepPrevious: true } }), true);
      view.render(tree('A'));
      await until(() => expect(view.text()).toBe('A:ok::false'));
      if (transition) transition(() => view.render(tree('B')));
      else view.render(tree('B'));
      await until(() => expect(view.text()).toContain('QueryError ReviewQuery failed: offline'));
      expect(requests.filter((id) => id === 'B')).toEqual(['B']);
    });

    it('a query changes from A to B and back while B is pending', async () => {
      const { client, responses, requests, answered } = server();
      const tree = (id: string) => bounded(client, h(Screen, { id, options: { keepPrevious: true } }));
      view.render(tree('A'));
      await until(() => expect(view.text()).toBe('A:ok::false'));
      const heldB = gate();
      responses.B = async (id) => (await heldB.promise, healthy(id));
      view.render(tree('B'));
      await until(() => expect(view.text()).toBe('A:ok::true'));
      view.render(tree('A'));
      await until(() => expect(view.text()).toBe('A:ok::false'));
      // B's answer, and without a cache A's request again: every request answered.
      heldB.release();
      await until(() => expect(answered.count).toBe(requests.length));
      await quiet();
      expect(view.text()).toBe('A:ok::false');
    });

    it('isStale reports that an object returned by a definition is being retained', async () => {
      const { client, responses, requests } = server();
      const def = {
        artifact: query,
        arity: 1,
        variables: (id: string) => [{ id }, id],
        read: (root: any) => root.user_12345678,
      };
      function Definition({ id }: { id: string }) {
        const value = bindings.startQuery(def, id, { keepPrevious: true });
        return value.name + ':' + bindings.isStale(value);
      }
      const tree = (id: string) => bounded(client, h(Definition, { id }));
      view.render(tree('A'));
      await until(() => expect(view.text()).toBe('A:false'));
      // B's answer is held until the test has looked: A's data is kept, and stale.
      const held = gate();
      responses.B = async (id) => (await held.promise, healthy(id));
      view.render(tree('B'));
      await until(() => expect(requests).toContain('B'));
      await wait(10);
      expect(view.text()).toBe('A:true');
      held.release();
      await until(() => expect(view.text()).toBe('B:false'));
    });

    it('polling and a manual refetch share at most one network request', async () => {
      const { client, responses, requests } = server();
      responses.A = async (id) => {
        await wait(65);
        return healthy(id);
      };
      view.render(bounded(client, h(Screen, { id: 'A', options: { pollInterval: 25, keepPrevious: true } })));
      await until(() => expect(view.text()).toBe('A:ok::false'));
      await until(() => expect(requests.length).toBeGreaterThanOrEqual(2));
      const before = requests.length;
      const refreshed = bindings.refetch(last);
      await wait(25);
      expect(requests.length).toBe(before);
      await refreshed;
    });

    it('a skipped query read gives the guard location and condition', async () => {
      const { client, requests } = server();
      const artifact = { ...skipQuery, verify: { conditions: { user_12345678: ['show'] } } };
      function UnexpectedRead() {
        const value = bindings.startQuery(artifact, { id: 'A', show: false });
        return value.user_12345678.name;
      }
      view.render(bounded(client, h(UnexpectedRead, null)));
      await until(() => expect(view.text()).toMatch(/user_12345678|user/));
      expect(view.text()).toContain('show');
      expect(requests).toEqual([]);
    });

    // What `const name = startQuery(definition, id, options); errorsOf(name)` compiles to: the
    // helpers take the handle declared with the call, whatever the definition returns.
    it.each([
      ['a string', (root: any) => root.user_12345678.name, 'A'],
      ['null', (root: any) => root.user_12345678.nick ?? null, 'null'],
      ['an array of strings', (root: any) => [root.user_12345678.name, root.user_12345678.id], 'A,A'],
    ])('errorsOf, isStale and refetch work on a definition that returns %s', async (_, read, shown) => {
      const { client, responses, requests, answered } = server();
      const def = { artifact: query, arity: 1, variables: (id: string) => [{ id }, id], read };
      let handle: object;
      function Definition({ id }: { id: string }) {
        handle = {};
        const value = bindings.startQuery(def, id, { partial: true }, handle);
        return (
          String(value) +
          ':' +
          bindings
            .errorsOf(handle)
            .map((error: any) => error.message)
            .join(',') +
          ':' +
          bindings.isStale(handle)
        );
      }
      responses.A = partial;
      view.render(bounded(client, h(Definition, { id: 'A' })));
      await until(() => expect(view.text()).toBe(`${shown}:bad nick:false`));
      // Graphcache asks again by itself for what the errors left out of its cache (in Preact,
      // whose urql hook reads the cache again after a render): a refetch while that request is
      // on its way shares it (see the next test). Either way the network answers after the call.
      const before = requests.length;
      const answeredBefore = answered.count;
      await expect(bindings.refetch(handle!)).rejects.toThrow('bad nick');
      expect(answered.count).toBeGreaterThan(answeredBefore);
      expect(requests.length).toBeLessThanOrEqual(before + 1);
      responses.A = (id) => healthy(id, null);
      await bindings.refetch(handle!);
      await until(() => expect(view.text()).toBe(`${shown}::false`));
    });

    // Forced: the refetch is called while a request for the same data is on its way (as
    // Graphcache's own, when it asks again for a partial read). The refetch shares it, also
    // where urql would send one more (when the key has a result to hand out again, React's
    // document cache): it takes the answer of that request, given after the call.
    it.skipIf(cache === 'none')(
      'a refetch while a request for its data is on its way takes an answer given after the call',
      async () => {
        const { client, responses, requests } = server();
        const def = {
          artifact: query,
          arity: 1,
          variables: (id: string) => [{ id }, id],
          read: (root: any) => root.user_12345678.name,
        };
        let handle: object;
        function Definition({ id }: { id: string }) {
          handle = {};
          const value = bindings.startQuery(def, id, { partial: true }, handle);
          return (
            String(value) +
            ':' +
            bindings
              .errorsOf(handle)
              .map((error: any) => error.message)
              .join(',')
          );
        }
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        responses.A = partial;
        const log = requestLog(client);
        try {
          view.render(bounded(client, h(Definition, { id: 'A' })));
          await until(() => expect(view.text()).toBe('A:bad nick'));
          // Graphcache may ask a partial read again by itself (as the first answer passes, before it
          // shows): once the client has the answer of every request sent, nothing is on its way (urql
          // would hand a request of the key on its way to the query below instead of sending it, its
          // answer not held).
          await until(() => expect(log.filter((entry) => entry.outcome === 'network').length).toBe(requests.length));
          // Every request from now on waits, and its answer says so.
          responses.A = async (id) => {
            await held;
            return { ...partial(id), errors: [{ message: 'held nick', path: ['user_12345678', 'nick'] }] };
          };
          const sent = requests.length;
          void client.query(toDocument(query), { id: 'A' }, { requestPolicy: 'network-only' }).toPromise();
          await until(() => expect(requests.length).toBeGreaterThan(sent));
          const before = requests.length;
          const refreshed = bindings.refetch(handle!);
          await wait(0);
          release();
          await expect(refreshed).rejects.toThrow('held nick');
          // It took the answer of the request on its way: nothing more was sent.
          expect(requests.length).toBe(before);
        } finally {
          log.stop();
          release();
        }
      },
    );

    // Forced: another query's answer moves the user the screen reads to one whose fields the
    // cache lacks. Graphcache asks the screen's query again by itself, misses inside its loop
    // guard and sends nothing (urql handed the last result out again as stale): tactiql asks it
    // once, the request the cache meant to send, and the screen shows the server's data.
    it.skipIf(cache !== 'graphcache').each([
      ['a component', false],
      ["a feed's page", true],
    ] as const)("%s whose query the cache's own dropped ask left waiting is asked once", async (_, feed) => {
      const { client, responses, operations } = server();
      const moved: OperationArtifact = {
        ...query,
        id: 'moved',
        name: 'MovedQuery',
        document: 'query MovedQuery($id: ID!) { user_12345678: user(id: $id) { __typename id } }',
      };
      view.render(bounded(client, feed ? h(Feed, { id: 'A' }) : h(Screen, { id: 'A' })));
      await until(() => expect(view.text()).toBe('A:ok::false'));
      // The server's user for A is B now.
      responses.A = () => healthy('B');
      await client.query(toDocument(moved), { id: 'A' }, { requestPolicy: 'network-only' }).toPromise();
      await until(() => expect(view.text()).toBe('B:ok::false'));
      const asked = feed ? 'ReviewFeedQuery' : 'ReviewQuery';
      expect(operations).toEqual([asked, 'MovedQuery', asked]);
    });

    // Forced: refetch(feed) while a request for its page is on its way (a fetch elsewhere, the
    // cache asking again): the refresh shares it, as refetch(query) does, and sends nothing.
    // With the page's subscription open (urql handed its result out again as stale: the page
    // waits for that request), and before it opens (Preact opens it after a frame: the refresh
    // waits for it, then finds the request on its way).
    it.skipIf(cache === 'none').each([
      ['open', true],
      ['not open yet', false],
    ])('refetch(feed) while a request for its page is on its way shares it (subscription %s)', async (_, opened) => {
      const { client, responses, requests } = server();
      // Operations open by key (urql tears a key's down when its last reader leaves).
      const open = new Set<number>();
      const watching = pipe(
        client.operations$,
        subscribe(
          (operation) => void (operation.kind === 'teardown' ? open.delete(operation.key) : open.add(operation.key)),
        ),
      );
      const frames = opened ? undefined : view.frames?.();
      const key = createRequest(toDocument(feedQuery), { id: 'A' }).key;
      const held = gate();
      let other: { unsubscribe(): void } | undefined;
      try {
        // No frame of the test before this one is left: each test's frames run when it ends (preact-frames.ts).
        view.render(bounded(client, h(Feed, { id: 'A' })));
        await until(() => expect(view.text()).toBe('A:ok::false'));
        // The feed is active once its page's subscription holds the page's operation open: at
        // mount in React, after a frame in Preact (a `refetch(feed)` before waits for it). The
        // first load's own operation has that key too, until its teardown, which may come after
        // its answer shows; with the frames held nothing opens it again.
        if (opened || !frames) await until(() => expect(open.has(key)).toBe(true));
        else await until(() => expect(open.has(key)).toBe(false));
        const feed = last;
        responses.A = async (id) => (await held.promise, healthy(id, 'held'));
        const sent = requests.length;
        other = pipe(
          client.query(toDocument(feedQuery), { id: 'A' }, { requestPolicy: 'network-only' }),
          subscribe(() => {}),
        );
        await until(() => expect(requests.length).toBe(sent + 1));
        const refreshed = bindings.refetch(feed);
        // Preact runs the feed's effects as the frame is painted: the feed is active now.
        frames?.release();
        await wait(0);
        held.release();
        await refreshed;
        await until(() => expect(view.text()).toBe('A:held::false'));
        expect(requests.length).toBe(sent + 1);
      } finally {
        frames?.release();
        held.release();
        other?.unsubscribe();
        watching.unsubscribe();
      }
    });

    // Forced: a refetch answered with neither data nor errors is no longer on its way: the
    // next refetch asks, and does not wait for it.
    it('a refetch after one answered with neither data nor errors asks itself', async () => {
      const { client, responses, requests } = server();
      const def = {
        artifact: query,
        arity: 1,
        variables: (id: string) => [{ id }, id],
        read: (root: any) => root.user_12345678.name,
      };
      let handle: object;
      function Definition({ id }: { id: string }) {
        handle = {};
        return String(bindings.startQuery(def, id, {}, handle));
      }
      view.render(bounded(client, h(Definition, { id: 'A' })));
      await until(() => expect(view.text()).toBe('A'));
      responses.A = () => ({ data: null });
      await bindings.refetch(handle!).catch(() => undefined);
      responses.A = healthy;
      const before = requests.length;
      const second = bindings.refetch(handle!).then(() => 'answered');
      expect(await second).toBe('answered');
      expect(requests.length).toBe(before + 1);
    });

    // Forced: the request on its way is let go of before its answer (its last reader left,
    // and urql tears it down): the refetch asks itself, and takes that answer.
    it.skipIf(cache === 'none')('a refetch whose request on its way is let go of asks itself', async () => {
      const { client, responses, requests } = server();
      const def = {
        artifact: query,
        arity: 1,
        variables: (id: string) => [{ id }, id],
        read: (root: any) => root.user_12345678.name,
      };
      let handle: object;
      function Definition({ id }: { id: string }) {
        handle = {};
        const value = bindings.startQuery(def, id, {}, handle);
        return String(value);
      }
      const held = gate();
      try {
        view.render(bounded(client, h(Definition, { id: 'A' })));
        await until(() => expect(view.text()).toBe('A'));
        view.unmount();
        responses.A = async (id) => (await held.promise, healthy(id, 'held'));
        const sent = requests.length;
        const reader = client
          .query(toDocument(query), { id: 'A' }, { requestPolicy: 'network-only' })
          .subscribe(() => {});
        await until(() => expect(requests.length).toBe(sent + 1));
        const refreshed = bindings.refetch(handle!);
        await wait(0);
        expect(requests.length).toBe(sent + 1);
        reader.unsubscribe();
        responses.A = (id) => healthy(id, 'own');
        await refreshed;
        expect(requests.length).toBe(sent + 2);
        expect((client.readQuery(toDocument(query), { id: 'A' })?.data as any)?.user_12345678.nick).toBe('own');
      } finally {
        held.release();
      }
    });

    it('isStale of a handle is true while keepPrevious keeps a scalar of the previous argument', async () => {
      const { client, responses, requests } = server();
      const def = {
        artifact: query,
        arity: 1,
        variables: (id: string) => [{ id }, id],
        read: (root: any) => root.user_12345678.name,
      };
      function Definition({ id }: { id: string }) {
        const handle = {};
        const value = bindings.startQuery(def, id, { keepPrevious: true }, handle);
        return value + ':' + bindings.isStale(handle);
      }
      const tree = (id: string) => bounded(client, h(Definition, { id }));
      view.render(tree('A'));
      await until(() => expect(view.text()).toBe('A:false'));
      // B's answer is held until the test has looked: A's scalar is kept, and stale.
      const held = gate();
      responses.B = async (id) => (await held.promise, healthy(id));
      view.render(tree('B'));
      await until(() => expect(requests).toContain('B'));
      await wait(10);
      expect(view.text()).toBe('A:true');
      held.release();
      await until(() => expect(view.text()).toBe('B:false'));
    });

    it('a hand-written boundary can recover on a remount after the failure hold', async () => {
      const { client, responses, requests } = server();
      responses.A = networkError;
      const tree = (key: string) =>
        h(
          bindings.Provider,
          { value: client },
          h(view.Boundary, { key }, h(view.Suspense, { fallback: 'loading' }, h(Screen, { id: 'A' }))),
        );
      view.render(tree('first'));
      await until(() => expect(view.text()).toBe('error: ReviewQuery failed: offline'));
      expect(requests).toEqual(['A']);
      // The failure hold (1000 ms; none here) is over once it has started: it counts from a
      // task after the render pass that handed the failure out (bindings.ts `failedNow`).
      holdFailures(-1);
      await failureHoldsStarted();
      responses.A = healthy;
      view.render(tree('second'));
      await until(() => expect(view.text()).toBe('A:ok::false'));
      expect(requests).toEqual(['A', 'A']);
    });

    it('keepPrevious on a feed handles quick A to B to A changes', async () => {
      const { client, responses, requests, answered } = server();
      const tree = (id: string) => bounded(client, h(Feed, { id, options: { keepPrevious: true } }));
      view.render(tree('A'));
      await until(() => expect(view.text()).toBe('A:ok::false'));
      const heldB = gate();
      responses.B = async (id) => (await heldB.promise, healthy(id));
      view.render(tree('B'));
      await until(() => expect(view.text()).toBe('A:ok::true'));
      view.render(tree('A'));
      await until(() => expect(view.text()).toBe('A:ok::false'));
      // B's answer, and without a cache A's request again: every request answered.
      heldB.release();
      await until(() => expect(answered.count).toBe(requests.length));
      await quiet();
      expect(view.text()).toBe('A:ok::false');
    });

    it('skipped feeds have no pages or requests, and refetch resolves', async () => {
      const { client, requests } = server();
      function ConditionalFeed({ show }: { show: boolean }) {
        last = bindings.startPages(
          skipQuery,
          () => [{ id: 'A', show }, null],
          (value: any) => (show ? value.user_12345678 : null),
          () => null,
          { keepPrevious: true },
        );
        return last.pages.map((item: any) => item.name).join(',') || 'empty';
      }
      const tree = (show: boolean) => bounded(client, h(ConditionalFeed, { show }));
      view.render(tree(false));
      await until(() => expect(view.text()).toBe('empty'));
      await bindings.refetch(last);
      await wait(40);
      expect(requests).toEqual([]);
      view.render(tree(true));
      await until(() => expect(view.text()).toBe('A'));
      view.render(tree(false));
      await until(() => expect(view.text()).toBe('empty'));
    });

    it('skip pauses polling and refetch and resumes on flip', async () => {
      const { client, requests } = server();
      function Skipped({ show, id }: any) {
        last = bindings.startQuery(skipQuery, { id, show }, { pollInterval: 30, keepPrevious: true });
        return show ? last.user_12345678.name : String(last.__typename);
      }
      const tree = (show: boolean, id: string) => bounded(client, h(Skipped, { show, id }));
      view.render(tree(false, 'A'));
      await until(() => expect(view.text()).toBe('Query'));
      await bindings.refetch(last);
      await wait(60);
      expect(requests).toEqual([]);
      view.render(tree(true, 'A'));
      await until(() => expect(view.text()).toBe('A'));
      await until(() => expect(requests.length).toBeGreaterThan(1));
      view.render(tree(false, 'A'));
      await until(() => expect(view.text()).toBe('Query'));
      await wait(15);
      const before = requests.length;
      await wait(70);
      expect(requests.length).toBe(before);
      view.render(tree(true, 'B'));
      await until(() => expect(view.text()).toBe('B'));
    });

    /** Renders `Screen` for `A` on a client restored from what a server rendered with the same exchanges. */
    async function hydrate(clientPolicy: any, options: any) {
      const ssrServer = ssrExchange({ isClient: false });
      const ssrClient = server(undefined, ssrServer).client;
      await ssrClient.query(toDocument(query), { id: 'A' }).toPromise();
      const ssr = ssrExchange({ isClient: true, initialState: ssrServer.extractData() });
      const hydrated = server(clientPolicy, ssr);
      view.render(bounded(hydrated.client, h(Screen, { id: 'A', options })));
      await until(() => expect(view.text()).toBe('A:ok::false'));
      return hydrated;
    }

    /**
     * How many requests each case takes, exactly. The first client render of server-rendered
     * data uses it as it is, whatever the policy and wherever it comes from (the call or the
     * client's default); the policy applies from the next request on.
     */
    describe('retry after a failed preload', () => {
      const returns = {
        object: (root: any) => ({ name: root.user_12345678.name }),
        scalar: (root: any) => root.user_12345678.name,
        root: (root: any) => root.user_12345678,
      };
      const cases = Object.keys(returns).flatMap((shape) => [
        ...['pending', 'settled'].flatMap((when) => [false, true].map((polling) => [shape, when, polling] as const)),
      ]);
      it.each(cases)('%s definition, preload %s when the render starts, polling %s', async (shape, when, polling) => {
        // A failure is held for a second, and a machine that stops for longer than that before the boundary shows it asks again.
        holdFailures(60_000);
        const { client, responses, requests } = server();
        const read = returns[shape as keyof typeof returns];
        const def = { artifact: query, arity: 1, variables: (id: string) => [{ id }, id], read };
        let failures = 2;
        // Pending: the preload's answer waits for the first render. view.render() only schedules
        // it, and on a busy machine the answer came first: the render then asked again.
        const rendered = gate();
        responses.A = async (id) => {
          if (when === 'pending' && failures === 2) await rendered.promise;
          return failures-- > 0 ? networkError() : healthy(id);
        };
        function Definition({ id }: { id: string }) {
          rendered.release();
          const value = bindings.startQuery(def, id, polling ? { pollInterval: 5000 } : undefined);
          return h('span', null, typeof value === 'object' ? value.name : value);
        }
        const preload = connect(client).preload(def as never, 'A' as never);
        if (when === 'settled') await preload;
        view.render(bounded(client, h(Definition, { id: 'A' })));
        await until(() => expect(view.text()).toBe('QueryError ReviewQuery failed: offline'));
        await preload;
        await wait(40);
        // Pending: the render shares the preload's request and throws its failure: one request.
        // Settled: the render asks again after the failed preload, and that fails too.
        expect(requests).toEqual(when === 'pending' ? ['A'] : ['A', 'A']);
        if (when === 'pending') {
          // The second failure answers the first retry.
          retry!();
          await until(() => expect(requests).toEqual(['A', 'A']));
          await until(() => expect(view.text()).toBe('QueryError ReviewQuery failed: offline'));
          await wait(40);
        }
        retry!();
        await until(() => expect(view.text()).toBe('A'));
        await wait(40);
        expect(view.text()).toBe('A');
        expect(requests).toEqual(['A', 'A', 'A']);
      });
    });

    // Without a cache exchange urql sends a `cache-only` read to the network: the watch hears a real answer.
    it.skipIf(cache === 'none')('a cache read of a request that failed leaves api.watch with the failure', async () => {
      const { client, responses } = server();
      responses.A = networkError;
      const def = {
        artifact: query,
        arity: 1,
        variables: (id: string) => [{ id }, id],
        read: (root: any) => root.user_12345678.name,
      };
      const states: any[] = [];
      const stop = connect(client).watch(def as never, 'A' as never, (state: any) => states.push(state));
      await until(() => expect(states.at(-1)?.error?.message).toBe('[Network] offline'));
      const seen = states.length;
      // What another part of the app may do: urql hands the answer to every reader of the request.
      client.readQuery(toDocument(query), { id: 'A' }, { requestPolicy: 'cache-only' });
      await wait(20);
      stop();
      expect(states.length).toBe(seen);
    });

    describe('requests', () => {
      it('a first mount sends one', async () => {
        const { client, requests } = server();
        view.render(bounded(client, h(Screen, { id: 'A' })));
        await until(() => expect(view.text()).toBe('A:ok::false'));
        await wait(80);
        expect(requests).toEqual(['A']);
      });

      it('a first mount in StrictMode sends one', async () => {
        const { client, requests } = server();
        view.render(bounded(client, h(Screen, { id: 'A' }), true));
        await until(() => expect(view.text()).toBe('A:ok::false'));
        await wait(80);
        expect(requests).toEqual(['A']);
      });

      it('a remount sends one more without a cache, none with one', async () => {
        const { client, requests } = server();
        view.render(bounded(client, h(Screen, { id: 'A', key: 'first' })));
        await until(() => expect(view.text()).toBe('A:ok::false'));
        await wait(40);
        view.render(bounded(client, h('p', null, 'away')));
        await until(() => expect(view.text()).toBe('away'));
        await wait(40);
        view.render(bounded(client, h(Screen, { id: 'A', key: 'second' })));
        await until(() => expect(view.text()).toBe('A:ok::false'));
        await wait(80);
        expect(requests).toEqual(cache === 'none' ? ['A', 'A'] : ['A']);
      });

      it.each([
        ['the default policy', undefined, undefined],
        ['cache-and-network as the client default', 'cache-and-network', undefined],
        ['cache-and-network on the call', undefined, { requestPolicy: 'cache-and-network' }],
        ['network-only as the client default', 'network-only', undefined],
        ['network-only on the call', undefined, { requestPolicy: 'network-only' }],
      ])('hydration with %s sends none', async (_, clientPolicy, options) => {
        const { requests } = await hydrate(clientPolicy, options);
        await wait(80);
        expect(requests).toEqual([]);
      });

      it('after hydration, the policy applies to the next request', async () => {
        const { client, requests } = await hydrate('cache-and-network', undefined);
        await wait(40);
        view.render(bounded(client, h(Screen, { id: 'B' })));
        await until(() => expect(view.text()).toBe('B:ok::false'));
        await wait(80);
        // cache-and-network: the request for B; with a cache, urql asks the network for it once more as it mounts.
        expect(requests.filter((id) => id === 'A')).toEqual([]);
        expect(requests.filter((id) => id === 'B').length).toBeGreaterThanOrEqual(1);
      });

      it('a failed first load sends one, and a retry one more', async () => {
        const { client, responses, requests } = server();
        responses.A = networkError;
        view.render(bounded(client, h(Screen, { id: 'A' }), true));
        await until(() => expect(view.text()).toBe('QueryError ReviewQuery failed: offline'));
        await wait(80);
        expect(requests).toEqual(['A']);
        responses.A = healthy;
        retry!();
        await until(() => expect(view.text()).toBe('A:ok::false'));
        await wait(80);
        expect(requests).toEqual(['A', 'A']);
      });

      it('a failed first load that renders longer than the hold sends one', async () => {
        const { client, responses, requests } = server();
        responses.A = networkError;
        holdFailures(40);
        let stalled = false;
        const busy = (ms: number) => {
          const end = performance.now() + ms;
          while (performance.now() < end) {}
        };
        function Slow({ id }: { id: string }) {
          try {
            return Screen({ id });
          } catch (error) {
            if (!stalled && error instanceof bindings.QueryError) {
              stalled = true;
              // A render longer than the hold: React yields after it and goes on in a later task.
              busy(100);
              // A busy machine between the two: a task that runs after tactiql's first timer and
              // before React goes on takes longer than the hold too. The failure stays held
              // until the render pass that got it ends, whatever the clock says.
              setTimeout(() => busy(100), 0);
            }
            throw error;
          }
        }
        view.render(bounded(client, h(Slow, { id: 'A' }), true));
        await until(() => expect(view.text()).toBe('QueryError ReviewQuery failed: offline'));
        await wait(80);
        expect(requests).toEqual(['A']);
      });
    });

    apiOnly('skipped definition preload, fetch and watch send nothing', async () => {
      const { client, requests } = server();
      const api = connect(client);
      const def = {
        __tactiql: true,
        artifact: skipQuery,
        arity: 1,
        variables: (show: boolean) => [{ id: 'A', show }, show],
        read: (root: any, show: boolean) => (show ? root.user_12345678 : null),
      };
      await api.preload(def as never, false as never);
      expect(await api.fetch(def as never, false as never)).toBeNull();
      const states: unknown[] = [];
      const stop = api.watch(def as never, false as never, (state: unknown) => states.push(state));
      await wait(40);
      stop();
      expect(requests).toEqual([]);
      expect(states).toEqual([{ data: null, loading: false, error: undefined }]);
    });
  });

  it('useAction catches a normal synchronous throw and tracks concurrent calls', async () => {
    let finish!: (value: string) => void;
    let run: (value: string) => Promise<unknown>;
    const error = new Error('sync');
    function Action() {
      const [action, pending, lastError] = bindings.useAction((value: string) => {
        if (value === 'bad') throw error;
        return new Promise((resolve) => {
          finish = resolve;
        });
      });
      run = action;
      return `${pending}:${lastError?.message ?? ''}`;
    }
    view.render(h(Action, null));
    await until(() => expect(view.text()).toBe('false:'));
    const waiting = run!('slow');
    await expect(run!('bad')).resolves.toBeUndefined();
    await until(() => expect(view.text()).toBe('true:sync'));
    view.unmount();
    finish('done');
    await expect(waiting).resolves.toBe('done');
  });

  it('useAction settles a call whose thrown value throws on every look (a revoked proxy)', async () => {
    let run: () => Promise<unknown>;
    let lastError: Error | undefined;
    function Action() {
      const [invoke, pending, error] = bindings.useAction(() => {
        const { proxy, revoke } = Proxy.revocable({}, {});
        revoke();
        throw proxy;
      });
      run = invoke;
      lastError = error;
      return pending ? 'pending' : 'idle';
    }
    view.render(h(Action, null));
    await until(() => expect(view.text()).toBe('idle'));
    await expect(run!()).resolves.toBeUndefined();
    await until(() => expect(lastError).toBeInstanceOf(Error));
    expect(view.text()).toBe('idle');
  });

  it('useAction never rejects even when the thrown value is an object without a string conversion', async () => {
    let run: () => Promise<unknown>;
    function Action() {
      const [invoke, pending] = bindings.useAction(() => {
        throw Object.create(null);
      });
      run = invoke;
      return pending ? 'pending' : 'idle';
    }
    view.render(h(Action, null));
    await until(() => expect(view.text()).toBe('idle'));
    let result = 'resolved';
    try {
      await run!();
    } catch (error) {
      result = (error as Error).message;
    }
    await wait(60);
    expect({ result, view: view.text() }).toEqual({ result: 'resolved', view: 'idle' });
  });
}
