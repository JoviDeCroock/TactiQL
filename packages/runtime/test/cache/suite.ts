/**
 * What a mutation's result, `refetch`, `remove`, `insert`, a typed patch and a subscription event change
 * on screen, against the server of `../optimistic.ts` behind urql's document cache and Graphcache, run in
 * React and Preact (`react-cache.test.ts`, `preact-cache.test.ts`), forward and as a `{ previous }` feed:
 * the set-up every part shares (`it` and `describe` for the direction, the components on screen, what they
 * saw, `start` and the watchdog over the event loop), and the parts by subject, called in the order they
 * were written; the parts of one pass over the two caches run inside that pass. The artifacts are in
 * `artifacts.ts`.
 */
import { cacheExchange, type Client } from '@urql/core';
import { afterEach, beforeEach, describe as vitestDescribe, expect, it as vitestIt, vi } from 'vitest';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import type { OperationArtifact, Pages } from '../../src/index.ts';
import { overlayCount } from '../../src/optimistic.ts';
import type { NextCallback, PageCallback, PageVariables } from '../../src/pages.ts';
import { mirroredBindings } from '../mirror.ts';
import { createServer, show, watchdog } from '../optimistic.ts';
import type { Bindings, View } from '../scenarios.ts';
import { afterPatches } from './after-patches.ts';
import {
  authorsQuery,
  boundedQuery,
  changed,
  type Connection,
  FEED_TEST,
  feedQuery,
  feedRuled,
  firstQuery,
  mirrorFeed,
  type Mutate,
  type Subscribe,
  type Todo,
  todoQuery,
  todosQuery,
} from './artifacts.ts';
import { subscriptionEvents } from './events.ts';
import { insertsAndRemoves } from './inserts-and-removes.ts';
import { pendingMutations } from './pending-mutations.ts';
import { refetchRule } from './refetch-rule.ts';
import { requestsAfterMutations } from './requests-after-mutations.ts';
import { results } from './results.ts';
import { settling } from './settling.ts';

/**
 * These scenarios never reset an error boundary: a view without `reset` runs them.
 * `direction: 'previous'` runs the feed's tests again as a `{ previous }` feed over the mirrored
 * list, case for case (see mirror.ts): what it shows, read the other way, is what the forward feed shows.
 */
export function cacheScenarios(
  view: Omit<View, 'reset'>,
  forward: Bindings & { startSubscription: unknown },
  direction: 'next' | 'previous' = 'next',
): void {
  const suite = createCacheSuite(view, forward, direction);
  results(suite);
  insertsAndRemoves(suite);
  subscriptionEvents(suite);
  for (const [label, exchange] of suite.caches) {
    requestsAfterMutations(suite, label, exchange);
    pendingMutations(suite, label, exchange);
    afterPatches(suite, label, exchange);
    settling(suite, label, exchange);
  }
  refetchRule(suite);
}

/** The components, what they saw and the helpers the parts share, with the hooks that unmount the view and watch the event loop after each test. */
function createCacheSuite(
  view: Omit<View, 'reset'>,
  forward: Bindings & { startSubscription: unknown },
  direction: 'next' | 'previous' = 'next',
) {
  const { h, Suspense, Boundary } = view;
  const mirrored = direction === 'previous';
  const bindings = mirrored ? mirroredBindings(forward, mirrorFeed) : forward;
  // Inside a group of feed tests (a describe whose body names the feed), every test runs.
  let feedGroup = false;
  const mirroredIt = (skip: boolean) => (name: string, fn: () => unknown, timeout?: number) => {
    if (feedGroup || FEED_TEST.test(String(fn)))
      vitestIt.skipIf(skip)(`${name} (a { previous } feed)`, fn as () => Promise<void>, timeout);
  };
  const it = (mirrored ? Object.assign(mirroredIt(false), { skipIf: mirroredIt }) : vitestIt) as typeof vitestIt;
  const describe = (
    mirrored
      ? (name: string, fn: () => void) => {
          if (!FEED_TEST.test(String(fn))) return;
          vitestDescribe(name, () => {
            feedGroup = true;
            try {
              fn();
            } finally {
              feedGroup = false;
            }
          });
        }
      : vitestDescribe
  ) as typeof vitestDescribe;
  const startQuery = bindings.startQuery as (artifact: OperationArtifact, variables?: object) => { todos: Todo[] };
  const startPages = bindings.startPages as <T>(
    artifact: OperationArtifact,
    variables: PageVariables,
    page: PageCallback,
    next: NextCallback,
  ) => Pages<T>;
  const startMutation = bindings.startMutation as () => Mutate;
  const startSubscription = bindings.startSubscription as () => Subscribe;

  const app = (client: Client, children: unknown[]) =>
    h(
      bindings.Provider,
      { value: client },
      h(Boundary, null, h(Suspense, { fallback: h('p', null, 'Loading') }, ...children)),
    );

  const seen = {
    texts: [] as string[],
    mutate: undefined as unknown as Mutate,
    feed: undefined as Pages<Connection> | undefined,
    list: undefined as unknown,
  };

  // @urql/preact keeps suspended queries by request key across clients: every test has its own limit.
  let run = 1000;
  function Todos() {
    const data = startQuery(todosQuery, { limit: run });
    const text = show(data.todos);
    seen.texts.push(text);
    return h('p', null, text);
  }
  function First() {
    const data = startQuery(firstQuery, { limit: run + 2 });
    return h('p', null, `first ${show(data.todos.slice(0, 2))}`);
  }
  /** `ruled`: compiled with the lists (`feedRuled`, or the artifact given), with `stableUnder` when given. */
  function Feed({ ruled, stableUnder }: { ruled?: boolean | OperationArtifact; stableUnder?: string[] }) {
    const feed = (startPages as (...args: unknown[]) => Pages<Connection>)(
      typeof ruled === 'object' ? ruled : ruled ? feedRuled : feedQuery,
      (after: string | null = null) => [{ first: 2, after }, after],
      (data: unknown) => (data as { todoPages: Connection }).todoPages,
      (page: unknown) =>
        (page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : undefined,
      ...(stableUnder ? [{ stableUnder }] : []),
    );
    seen.feed = feed;
    return h('p', null, `feed ${show(feed.pages.flatMap((page) => page.edges).map((edge) => edge.node))}`);
  }
  /**
   * The todos read as a list bounded by `first: 5` (the test server leaves `first` out: it executes without validating, so
   * the list shows every todo): what an insert `into: { …, args: { first: 5, limit } }` names.
   */
  function Bounded({ limit }: { limit: number }) {
    const data = startQuery(boundedQuery, { first: 5, limit });
    return h('p', null, show(data.todos));
  }
  /** A plain query of the todos, compiled with the lists (`listRuled`, or the artifact given). */
  function List({ artifact }: { artifact: OperationArtifact }) {
    const data = startQuery(artifact, { limit: run });
    seen.list = data;
    return h('p', null, `list ${show(data.todos)}`);
  }
  function Authors() {
    const data = startQuery(authorsQuery, { limit: run }) as unknown as {
      todos: (Todo & { author: { name: string } | null })[];
    };
    return h('p', null, data.todos.map((todo) => `${todo.id}:${todo.author?.name ?? '-'}`).join(' '));
  }
  function Mutator() {
    seen.mutate = startMutation();
    return null;
  }
  function Detail({ id }: { id: string }) {
    const data = startQuery(todoQuery, { id }) as unknown as { todo: Todo };
    return h('p', null, `detail ${data.todo ? show([data.todo]) : 'gone'}`);
  }
  function Events({ refetch }: { refetch?: string[] }) {
    const event = startSubscription()(changed, 'todoChanged', {}, undefined, refetch ? { refetch } : undefined) as
      | Todo
      | undefined;
    return h('p', null, `event ${event ? show([event]) : '-'}`);
  }

  let dog: ReturnType<typeof watchdog> | undefined;
  beforeEach(() => {
    dog = watchdog();
  });
  afterEach(() => {
    view.unmount();
    dog?.restore();
    vi.restoreAllMocks();
    expect(dog?.tripped, 'the event loop was starved by microtasks queued without end').toBe(false);
  });

  const start = (client: Client, ...children: unknown[]) => {
    run++;
    seen.texts = [];
    view.render(app(client, children));
    return client;
  };
  const text = () => view.text();
  const list = () => /^[^f]*?((?:\S+:[ox] ?)+)/.exec(text())?.[1]?.trim() ?? '';
  const plain = (client: Client) => overlayCount(client) === 0;
  const after = (server: ReturnType<typeof createServer>, operation: string, answered: number) =>
    server.requests.filter((request) => request.operation === operation && request.after >= answered);
  const ALL = 't1:o t2:o t3:o t4:o t5:o';
  const caches = [
    ['document cache', () => cacheExchange],
    ['Graphcache', () => graphcache()],
  ] as const;
  return {
    view,
    forward,
    h,
    mirrored,
    bindings,
    it,
    describe,
    startQuery,
    startPages,
    startMutation,
    startSubscription,
    app,
    seen,
    Todos,
    First,
    Feed,
    Bounded,
    List,
    Authors,
    Mutator,
    Detail,
    Events,
    start,
    text,
    list,
    plain,
    after,
    ALL,
    caches,
    get run() {
      return run;
    },
    set run(value) {
      run = value;
    },
  };
}

export type CacheSuite = ReturnType<typeof createCacheSuite>;
