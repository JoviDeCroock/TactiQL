/**
 * The runtime's policies, against a real GraphQL executor behind urql's document cache:
 * QueryBoundary, not running a query, polling, keepPrevious, useAction, `null` cursors and
 * hydration. The same scenarios run in React and Preact (`react-pages.test.ts`,
 * `preact-pages.test.ts`).
 */
import { Client, cacheExchange, fetchExchange, ssrExchange } from '@urql/core';
import { afterEach, expect, it } from 'vitest';
import { toDocument, type OperationArtifact, type Pages } from '../src/index.ts';
import type { NextCallback, PageCallback, PageVariables } from '../src/pages.ts';
import { createServer, gate, heldTimers, until, type Bindings, type View } from './scenarios.ts';

interface Todo {
  id: string;
  text: string;
}
interface Connection {
  edges: { cursor: string; node: Todo }[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

const todosQuery: OperationArtifact = {
  kind: 'query',
  name: 'TodosQuery',
  id: 'todos',
  document: 'query TodosQuery($limit: Int) { todos(limit: $limit) { __typename id text } }',
  typenames: ['Todo'],
};

/** `show ? startQuery().todos({ limit }) : null`: every root field is under `$show`. */
const guardedQuery: OperationArtifact = {
  kind: 'query',
  name: 'GuardedQuery',
  id: 'guarded',
  document:
    'query GuardedQuery($show: Boolean!, $limit: Int) { todos(limit: $limit) @include(if: $show) { __typename id text } }',
  typenames: ['Todo'],
  skip: { root: 'Query', unless: [['show']] },
  guards: ['show'],
};

/** `startPages((query, after = null) => (enabled ? query.todoPages({ first: 2, after, prefix }) : null), ...)`. */
const feedQuery: OperationArtifact = {
  kind: 'query',
  name: 'FeedQuery',
  id: 'feed',
  document:
    'query FeedQuery($enabled: Boolean!, $first: Int!, $after: String, $prefix: String) { todoPages(first: $first, after: $after, prefix: $prefix) ' +
    '@include(if: $enabled) { __typename edges { __typename cursor node { __typename id text } } pageInfo { __typename hasNextPage endCursor } } }',
  typenames: ['Todo'],
  skip: { root: 'Query', unless: [['enabled']] },
  guards: ['enabled'],
};

/** `startQuery()` reading `todos({ limit: 1 })`, and `todos({ limit: 3 })` only when `more`. */
const detailQuery: OperationArtifact = {
  kind: 'query',
  name: 'DetailQuery',
  id: 'detail',
  document:
    'query DetailQuery($more: Boolean!) { todos(limit: 1) { __typename id text } more: todos(limit: 3) @include(if: $more) { __typename id text } }',
  typenames: ['Todo'],
  guards: ['more'],
};

/**
 * `<Price todo={todo} />` reading `todo.price({ currency: useContext(Currency) })` under a
 * `startQuery().todos({ limit: 3 })`: the compiler makes the context read a variable of the query.
 */
const pricesQuery: OperationArtifact = {
  kind: 'query',
  name: 'PricesQuery',
  id: 'prices',
  document:
    'query PricesQuery($currency: String) { todos(limit: 3) { __typename id text price(currency: $currency) } }',
  typenames: ['Todo'],
};

const removeMutation: OperationArtifact = {
  kind: 'mutation',
  name: 'RemoveMutation',
  id: 'remove',
  document: 'mutation RemoveMutation($id: ID!) { removeTodo(id: $id) { __typename id } }',
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface PolicyBindings extends Bindings {
  QueryBoundary: unknown;
  isStale: unknown;
  useAction: unknown;
}

export function policyScenarios(view: View, bindings: PolicyBindings): void {
  const { h, Suspense, Boundary } = view;
  const startQuery = bindings.startQuery as (
    artifact: OperationArtifact,
    variables?: object,
    options?: object,
  ) => Record<string, unknown>;
  const startPages = bindings.startPages as <T>(
    artifact: OperationArtifact,
    variables: PageVariables,
    page: PageCallback,
    next: NextCallback,
    options?: object,
  ) => Pages<T>;
  const isStale = bindings.isStale as (target: unknown) => boolean;
  const useAction = bindings.useAction as <A extends unknown[], R>(
    action: (...args: A) => Promise<R>,
  ) => readonly [(...args: A) => Promise<R | undefined>, boolean, Error | undefined];
  const startMutation = bindings.startMutation as () => (
    artifact: OperationArtifact,
    field: string,
    variables: object,
  ) => Promise<unknown>;
  const { refetch, QueryBoundary } = bindings;

  let fallbacks = 0;
  const Loading = () => {
    fallbacks++;
    return h('p', null, 'Loading');
  };
  const app = (client: Client, child: unknown) =>
    h(bindings.Provider, { value: client }, h(Boundary, null, h(Suspense, { fallback: h(Loading, null) }, child)));
  const seen: {
    query?: unknown;
    feed?: Pages<unknown>;
    retry?: () => void;
    run?: (...args: never[]) => Promise<unknown>;
    stale: boolean[];
  } = { stale: [] };

  function Todos(props: { limit: number; options?: object }) {
    const query = startQuery(todosQuery, { limit: props.limit }, props.options);
    seen.query = query;
    seen.stale.push(isStale(query));
    return h('p', null, (query.todos as Todo[]).map((todo) => todo.text).join(','));
  }

  function Guarded(props: { show: boolean; limit?: number; options?: object }) {
    const query = startQuery(guardedQuery, { show: props.show, limit: props.limit ?? 2 }, props.options);
    seen.query = query;
    seen.stale.push(isStale(query));
    if (!props.show) return h('p', null, `hidden ${String(query.__typename)} ${Object.keys(query).length}`);
    return h('p', null, (query.todos as Todo[]).map((todo) => todo.text).join(','));
  }

  function Feed(props: { enabled?: boolean; prefix?: string; options?: object }) {
    const enabled = props.enabled ?? true;
    const feed = startPages<Connection>(
      feedQuery,
      (after = null) => [{ enabled, first: 2, after, prefix: props.prefix }, after],
      (query) => (enabled ? (query as { todoPages: Connection }).todoPages : null),
      // A public API's `null` cursor means there are no more pages.
      (page) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : null),
      props.options,
    );
    seen.feed = feed as Pages<unknown>;
    seen.stale.push(isStale(feed));
    const texts = feed.pages.flatMap((page) => page.edges).map((edge) => edge.node.text);
    return h('p', null, `feed:${texts.join(',')}${feed.hasMore ? ' +' : ''}`);
  }

  afterEach(() => {
    view.unmount();
    seen.stale = [];
    seen.query = seen.feed = seen.retry = seen.run = undefined;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  // QueryBoundary

  const bounded = (client: Client, child: unknown, fallback?: unknown) =>
    h(
      bindings.Provider,
      { value: client },
      h(QueryBoundary, {
        pending: h(Loading, null),
        fallback:
          fallback ??
          ((error: Error, retry: () => void) => {
            seen.retry = retry;
            return h('p', null, `failed: ${error.message}`);
          }),
        children: child,
      }),
    );

  it('QueryBoundary: pending while loading; one failing query of two shows the fallback, and retry renders both', async () => {
    const server = createServer();
    let failing = true;
    server.failIf = (variables) => failing && variables.limit === 3;
    server.delay = () => 20;
    const client = server.client();
    view.render(bounded(client, [h(Todos, { key: 'a', limit: 2 }), h(Todos, { key: 'b', limit: 3 })]));
    await until(() => expect(view.text()).toBe('Loading'));
    await until(() => expect(view.text()).toBe('failed: TodosQuery failed: The server is down'));
    failing = false;
    seen.retry!();
    await until(() => expect(view.text()).toBe('t1,t2t1,t2,t3'));
  });

  it('QueryBoundary: a network that stays down asks once per retry, and retry keeps working', async () => {
    const server = createServer();
    server.fail = 1000;
    server.delay = () => 20;
    view.render(bounded(server.client(), h(Todos, { limit: 2 })));
    await until(() => expect(view.text()).toBe('failed: TodosQuery failed: The server is down'));
    for (let attempt = 1; attempt <= 3; attempt++) {
      const before = server.requests.length;
      seen.retry!();
      await until(() => expect(view.text()).toBe('Loading'));
      await until(() => expect(view.text()).toBe('failed: TodosQuery failed: The server is down'));
      expect(server.requests.length).toBe(before + 1);
    }
    await until(() => expect(server.requests).toHaveLength(4));
    await sleep(60);
    expect(server.requests).toHaveLength(4);
    server.fail = 0;
    seen.retry!();
    await until(() => expect(view.text()).toBe('t1,t2'));
  });

  it('QueryBoundary: an element as the fallback, and errors that are not query errors', async () => {
    const server = createServer();
    function Throws(): never {
      throw new Error('boom');
    }
    view.render(bounded(server.client(), h(Throws, null), h('p', null, 'Something went wrong')));
    await until(() => expect(view.text()).toBe('Something went wrong'));
    view.unmount();
    view.render(bounded(server.client(), h(Throws, null)));
    await until(() => expect(view.text()).toBe('failed: boom'));
  });

  // Not running a query

  it('sends nothing while every root field is excluded, and hands out the empty root', async () => {
    const server = createServer();
    server.fail = 1000;
    const client = server.client();
    view.render(app(client, h(Guarded, { show: false })));
    await until(() => expect(view.text()).toBe('hidden Query 1'));
    // refetch of a skipped query resolves at once, without a request.
    await refetch(seen.query);
    await sleep(30);
    expect(server.requests).toHaveLength(0);
  });

  it('a skipped query that is no longer skipped is a first load; skipped again, its result is let go', async () => {
    const server = createServer();
    server.delay = () => 20;
    const client = server.client();
    const tree = (show: boolean, limit = 2) =>
      app(client, h(Guarded, { show, limit, options: { keepPrevious: true } }));
    view.render(tree(false));
    await until(() => expect(view.text()).toBe('hidden Query 1'));
    const before = fallbacks;
    view.render(tree(true));
    await until(() => expect(view.text()).toBe('t1,t2'));
    expect(fallbacks).toBeGreaterThan(before);
    expect(server.requests).toHaveLength(1);
    view.render(tree(false));
    await until(() => expect(view.text()).toBe('hidden Query 1'));
    // Shown again with other variables: nothing is kept from before, so it suspends.
    const hidden = fallbacks;
    view.render(tree(true, 3));
    await until(() => expect(view.text()).toBe('t1,t2,t3'));
    expect(fallbacks).toBeGreaterThan(hidden);
  });

  it('a skipped feed sends nothing, has no pages, and refetch resolves at once', async () => {
    const server = createServer();
    view.render(app(server.client(), h(Feed, { enabled: false })));
    await until(() => expect(view.text()).toBe('feed:'));
    expect(seen.feed!.pages).toEqual([]);
    expect(seen.feed!.hasMore).toBe(false);
    await refetch(seen.feed);
    await sleep(20);
    expect(server.requests).toHaveLength(0);
  });

  // Polling

  it('pollInterval refetches while mounted, one request at a time, keeps the data when one fails, and stops on unmount', async () => {
    // The poll's ticks are the test's to fire: each is counted, not timed.
    const interval = 60_000;
    const ticks = heldTimers(interval / 2);
    try {
      const server = createServer();
      const client = server.client();
      view.render(app(client, h(Todos, { limit: 2, options: { pollInterval: interval } })));
      await until(() => expect(view.text()).toBe('t1,t2'));
      await until(() => expect(ticks.pending()).toBe(1));
      server.revise('!');
      await ticks.until(() => expect(view.text()).toBe('t1!,t2!'));
      // A slow response: while it is on its way no timer is set, so no second refetch goes out.
      await until(() => expect(ticks.pending()).toBe(1));
      const slow = gate();
      server.hold = () => slow.promise;
      const before = server.requests.length;
      ticks.fire();
      await until(() => expect(server.requests.length).toBe(before + 1));
      expect(ticks.pending()).toBe(0);
      slow.release();
      await until(() => expect(ticks.pending()).toBe(1));
      expect(server.requests.length).toBe(before + 1);
      server.hold = () => undefined;
      // A failed refetch is ignored: the data stays.
      server.fail = 1;
      ticks.fire();
      await until(() => expect(server.fail).toBe(0));
      await until(() => expect(ticks.pending()).toBe(1));
      expect(view.text()).toBe('t1!,t2!');
      view.unmount();
      // Its timer goes with it (in Preact once the passive cleanups ran, after paint).
      await until(() => expect(ticks.pending()).toBe(0));
    } finally {
      ticks.restore();
    }
  });

  it('pollInterval waits while the page is hidden, and refetches at once on becoming visible after an interval', async () => {
    const interval = 60_000;
    const ticks = heldTimers(interval / 2);
    try {
      const server = createServer();
      view.render(app(server.client(), h(Todos, { limit: 2, options: { pollInterval: interval } })));
      await until(() => expect(view.text()).toBe('t1,t2'));
      await until(() => expect(ticks.pending()).toBe(1));
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      const before = server.requests.length;
      // A tick while hidden sends nothing and sets no timer: becoming visible resumes the poll.
      ticks.fire();
      expect({ requests: server.requests.length - before, timers: ticks.pending() }).toEqual({
        requests: 0,
        timers: 0,
      });
      ticks.advance(interval);
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new window.Event('visibilitychange') as unknown as Event);
      // An interval passed: the refetch is due now, not after another interval.
      expect(ticks.pending()).toBe(0);
      await until(() => expect(server.requests.length).toBe(before + 1));
    } finally {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      ticks.restore();
    }
  });

  // keepPrevious

  it('keepPrevious shows the previous data while new variables load, stale, without a fallback', async () => {
    const server = createServer();
    const client = server.client();
    view.render(app(client, h(Todos, { limit: 2, options: { keepPrevious: true } })));
    await until(() => expect(view.text()).toBe('t1,t2'));
    const before = fallbacks;
    const held = gate();
    server.hold = () => held.promise;
    const asked = server.requests.length;
    seen.stale = [];
    view.render(app(client, h(Todos, { limit: 3, options: { keepPrevious: true } })));
    // The answer is held until the test has looked.
    await until(() => expect(server.requests.length).toBe(asked + 1));
    await sleep(10);
    expect(view.text()).toBe('t1,t2');
    expect(seen.stale.at(-1)).toBe(true);
    held.release();
    await until(() => expect(view.text()).toBe('t1,t2,t3'));
    expect(seen.stale.at(-1)).toBe(false);
    expect(fallbacks).toBe(before);
  });

  it('a context value every query computes: switching it re-runs the query once, updates every read, and keeps the page on screen', async () => {
    const { createContext, useContext, useState } = view.hooks!;
    const server = createServer();
    const client = server.client();
    const Currency = createContext('EUR') as { Provider: unknown };
    let setCurrency!: (value: string) => void;
    function Settings(props: { children?: unknown }) {
      const [currency, set] = useState('EUR');
      setCurrency = set;
      return h(Currency.Provider, { value: currency }, props.children);
    }
    const Price = (props: { todo: Todo & { price: string } }) => h('li', null, props.todo.price);
    let renders = 0;
    function Prices() {
      renders++;
      // What the compiler writes where the query starts: the context read as a variable.
      const query = startQuery(pricesQuery, { currency: useContext(Currency) }, { keepPrevious: true });
      seen.stale.push(isStale(query));
      return h(
        'ul',
        null,
        ...(query.todos as (Todo & { price: string })[]).map((todo) => h(Price, { key: todo.id, todo })),
      );
    }
    // The owner is an element made outside `Settings`: only the context re-renders it.
    view.render(app(client, h(Settings, null, h(Prices, null))));
    await until(() => expect(view.text()).toBe('1 EUR2 EUR3 EUR'));
    const before = { requests: server.requests.length, fallbacks, renders };
    const held = gate();
    server.hold = () => held.promise;
    seen.stale = [];
    setCurrency('USD');
    // The answer is held until the test has looked.
    await until(() => expect(server.requests.length).toBe(before.requests + 1));
    await sleep(10);
    expect(view.text()).toBe('1 EUR2 EUR3 EUR');
    expect(seen.stale.at(-1)).toBe(true);
    expect(renders).toBeGreaterThan(before.renders);
    held.release();
    await until(() => expect(view.text()).toBe('1 USD2 USD3 USD'));
    expect(seen.stale.at(-1)).toBe(false);
    expect(server.requests.slice(before.requests).map((request) => request.variables)).toEqual([{ currency: 'USD' }]);
    expect(fallbacks).toBe(before.fallbacks);
  });

  it('keepPrevious does not keep data across a change of a variable that decides what is selected', async () => {
    const server = createServer();
    const client = server.client();
    function Detail(props: { more: boolean }) {
      const query = startQuery(detailQuery, { more: props.more }, { keepPrevious: true });
      const texts = (query.todos as Todo[]).map((todo) => todo.text);
      // Read under the condition the compiler hoisted: only when `more`.
      if (props.more) texts.push('|', ...(query.more as Todo[]).map((todo) => todo.text));
      return h('p', null, texts.join(','));
    }
    view.render(app(client, h(Detail, { more: false })));
    await until(() => expect(view.text()).toBe('t1'));
    server.delay = () => 30;
    // The data of `more: false` has no `more`: showing it would break the read.
    const before = fallbacks;
    view.render(app(client, h(Detail, { more: true })));
    await until(() => expect(view.text()).toBe('t1,|,t1,t2,t3'));
    expect(fallbacks).toBeGreaterThan(before);
  });

  it('keepPrevious on a feed keeps its pages while the first page of new variables loads', async () => {
    const server = createServer();
    const client = server.client();
    view.render(app(client, h(Feed, { options: { keepPrevious: true } })));
    await until(() => expect(view.text()).toBe('feed:t1,t2 +'));
    const held = gate();
    server.hold = () => held.promise;
    const asked = server.requests.length;
    seen.stale = [];
    view.render(app(client, h(Feed, { prefix: 't1', options: { keepPrevious: true } })));
    // The answer is held until the test has looked.
    await until(() => expect(server.requests.length).toBe(asked + 1));
    await sleep(10);
    expect(view.text()).toBe('feed:t1,t2');
    expect(seen.stale.at(-1)).toBe(true);
    held.release();
    await until(() => expect(view.text()).toBe('feed:t1'));
    expect(seen.stale.at(-1)).toBe(false);
  });

  // null cursors

  it('a next callback returning null means there are no more pages', async () => {
    const server = createServer(4);
    view.render(app(server.client(), h(Feed, null)));
    await until(() => expect(view.text()).toBe('feed:t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('feed:t1,t2,t3,t4'));
    expect(seen.feed!.hasMore).toBe(false);
  });

  // useAction

  it('useAction: pending while the action runs, what it returns, and undefined without rejecting when it fails', async () => {
    const server = createServer();
    function Remove() {
      const mutate = startMutation();
      const [run, pending, error] = useAction(async (id: string) => {
        await sleep(20);
        if (id === 'none') throw new Error('Could not remove');
        return ((await mutate(removeMutation, 'removeTodo', { id })) as Todo).id;
      });
      seen.run = run as never;
      return h('p', null, `${pending ? 'pending' : 'idle'}${error ? `: ${error.message}` : ''}`);
    }
    view.render(app(server.client(), h(Remove, null)));
    await until(() => expect(view.text()).toBe('idle'));
    const run = seen.run as (id: string) => Promise<unknown>;
    const done = run('t1');
    await until(() => expect(view.text()).toBe('pending'));
    expect(await done).toBe('t1');
    await until(() => expect(view.text()).toBe('idle'));
    expect(server.todos.map((todo) => todo.id)).not.toContain('t1');
    // The function is the same across renders.
    expect(seen.run).toBe(run);
    await expect(run('none')).resolves.toBeUndefined();
    await until(() => expect(view.text()).toBe('idle: Could not remove'));
  });

  it('useAction: the error of the last call, cleared by the next; values that are not errors become one', async () => {
    const server = createServer();
    let outcome: () => Promise<string> = async () => 'ok';
    function Act() {
      const [run, pending, error] = useAction(() => outcome());
      seen.run = run as never;
      return h('p', null, `${pending ? 'pending' : 'idle'}${error ? `: ${error.message}` : ''}`);
    }
    view.render(app(server.client(), h(Act, null)));
    await until(() => expect(view.text()).toBe('idle'));
    outcome = async () => {
      await sleep(5);
      throw 'nope';
    };
    expect(await (seen.run as () => Promise<unknown>)()).toBeUndefined();
    await until(() => expect(view.text()).toBe('idle: nope'));
    let resolve!: (value: string) => void;
    outcome = () => new Promise((done) => (resolve = done));
    const next = (seen.run as () => Promise<unknown>)();
    await until(() => expect(view.text()).toBe('pending'));
    resolve('fine');
    expect(await next).toBe('fine');
    await until(() => expect(view.text()).toBe('idle'));
  });

  // Hydration

  it('cache-and-network does not fetch again what server rendering restored, and does on a later mount', async () => {
    const server = createServer();
    const rendering = ssrExchange({ isClient: false });
    const serverClient = new Client({
      url: 'http://localhost/graphql',
      exchanges: [cacheExchange, rendering, fetchExchange],
      fetch: server.fetch,
      preferGetMethod: false,
    });
    await serverClient.query(toDocument(todosQuery), { limit: 2 }).toPromise();
    const restored = ssrExchange({ isClient: true, initialState: rendering.extractData() });
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [cacheExchange, restored, fetchExchange],
      fetch: server.fetch,
      preferGetMethod: false,
    });
    server.requests.length = 0;
    const options = { requestPolicy: 'cache-and-network' };
    view.render(app(client, h(Todos, { key: 'a', limit: 2, options })));
    await until(() => expect(view.text()).toBe('t1,t2'));
    await sleep(40);
    expect(server.requests).toHaveLength(0);
    // Mounted after the first render committed: shown from the cache and refreshed.
    server.revise('!');
    view.render(app(client, [h(Todos, { key: 'a', limit: 2, options }), h(Todos, { key: 'b', limit: 2, options })]));
    await until(() => expect(view.text()).toBe('t1!,t2!t1!,t2!'));
    expect(server.requests.length).toBeGreaterThan(0);
  });
}
