/**
 * `api.live(feedDefinition, arg)`: a feed definition's pages as signals, run by the page chain outside
 * rendering.
 */
import { batch, effect, type ReadonlySignal, untracked } from '@preact/signals-core';
import { type Client, CombinedError, createRequest, type OperationContext } from '@urql/core';
import { chainOfDefinition, type CompiledFeedDefinition, consumePreload, onAnswer, pageVariables, preloaded, registerTarget, sameShape, skippedBy } from '../client.ts';
import { type FeedError, feedError, NO_ERRORS } from '../errors.ts';
import { guardData, liveMocks, type MockedState } from '../guard.ts';
import { type OperationArtifact, type QueryErrorEntry, toDocument, withTypenames } from '../index.ts';
import { type createPages, type PagesRun, type PagesView, sameParam } from '../pages.ts';
import { features, notInstalled } from '../features.ts';
import { callDirectives, changedBy } from '../directives.ts';
import { because } from '../reasons.ts';
import { changedNames, type Clients, directivesOf, isSignal, ownRead, Reading } from './live.ts';
import type { LiveOptions } from '../signals.ts';

/** What `api.live()` returns for a feed definition: its pages as signals, and how to load the next one. */
export interface LiveFeed<T> {
  /** One entry per loaded page: what the page function returned for it; empty until the first page is in. */
  readonly pages: ReadonlySignal<readonly T[]>;
  /** Whether the next function gave a parameter for a page after the last one. */
  readonly hasMore: ReadonlySignal<boolean>;
  /** Whether the first page, or a page `loadMore()` asked for, is on its way. */
  readonly loading: ReadonlySignal<boolean>;
  /** What failed last, and during what (see `FeedError`); cleared when it is asked again. */
  readonly error: ReadonlySignal<FeedError | undefined>;
  /** Loads the next page. Never rejects; does nothing while loading, when there is none, or while nothing observes the feed. */
  loadMore(): Promise<void>;
  /** Does again what failed (`error.value.during`); nothing when nothing failed. Never rejects. */
  retry(): Promise<void>;
  /** Stops it for good (hot reload, tests): nothing is requested after this. */
  dispose(): void;
}

/**
 * What `api.live()` returns for a `{ previous }` feed definition (`definePages(page, { previous })`):
 * its pages in list order, the earliest loaded first, and the members of its direction.
 */
export interface LivePreviousFeed<T> {
  /** One entry per loaded page, in list order; empty until the first page is in. */
  readonly pages: ReadonlySignal<readonly T[]>;
  /** Whether `previous` gave a parameter for a page before the first one in `pages`. */
  readonly hasPrevious: ReadonlySignal<boolean>;
  /** Whether the first page, or a page `loadPrevious()` asked for, is on its way. */
  readonly loading: ReadonlySignal<boolean>;
  /** What failed last, and during what (see `FeedError`); cleared when it is asked again. */
  readonly error: ReadonlySignal<FeedError | undefined>;
  /** Loads the page before the first one. Never rejects; does nothing while loading, when there is none, or while nothing observes the feed. */
  loadPrevious(): Promise<void>;
  /** Does again what failed (`error.value.during`); nothing when nothing failed. Never rejects. */
  retry(): Promise<void>;
  /** Stops it for good (hot reload, tests): nothing is requested after this. */
  dispose(): void;
}

/** What the four signals of a live feed show, written together. */
interface FeedState {
  readonly pages: readonly unknown[];
  readonly hasMore: boolean;
  readonly loading: boolean;
  readonly error: FeedError | undefined;
  readonly errors: readonly QueryErrorEntry[];
  /** The pages of an earlier argument, kept while the new one's first page loads (`keepPrevious`), or pages that overlapped. */
  readonly stale: boolean;
}

const NO_PAGES: readonly unknown[] = Object.freeze([]);
const LOADING: FeedState = Object.freeze({ pages: NO_PAGES, hasMore: false, loading: true, error: undefined, errors: NO_ERRORS, stale: false });

/** What a live feed shows with no client (signed out), or disposed before its first page: nothing, and nothing on its way. */
const NOTHING: FeedState = Object.freeze({ ...LOADING, loading: false });

/** The page chain outside rendering: the one `startPages()` runs, with no hooks (see `runPages`). */
let outside: ReturnType<typeof createPages> | undefined;
const feedContexts = new WeakMap<Client, WeakMap<OperationArtifact, Partial<OperationContext>>>();
function outsidePages(): ReturnType<typeof createPages> {
  const rendering = (): never => {
    throw new Error('tactiql: a live feed does not render.');
  };
  if (outside) return outside;
  if (!features.pages) throw notInstalled('api.live() of a feed definition', '@tactiql/runtime/feeds', 'installFeeds()');
  return (outside = features.pages({
    useClient: rendering,
    useState: rendering,
    useEffect: rendering,
    useLayoutEffect: rendering,
    awaitResult: rendering,
    failedLoad: rendering,
    release: () => {},
    // Nothing rendered it: what is held of page one (a preload's, without a cache) is what its later answers bring.
    held: (client, key, listener) => ({ latest: undefined, stop: onAnswer(client, key, listener) }),
    handOut: (data, artifact, variables) => guardData(data, artifact, variables, true),
    queryContext: (client, artifact) => {
      let byArtifact = feedContexts.get(client);
      if (!byArtifact) feedContexts.set(client, (byArtifact = new WeakMap()));
      let context = byArtifact.get(artifact);
      if (!context) byArtifact.set(artifact, (context = withTypenames(artifact, undefined) ?? {}));
      return context;
    },
    toDocument,
    skipped: skippedBy,
    sameShape,
    parentErrors: () => undefined,
    parentStale: () => false,
    parentTag: () => undefined,
  }));
}

/**
 * `api.live(feedDefinition, arg)`: the definition's pages as signals. Lazy and shared like a
 * live query: the first subscriber starts it (its first page, from the cache or a preload when
 * there), the pages stay while anything observes them, and the last one leaving stops it (the
 * pages it showed stay readable; the next subscriber starts again at page one). The argument
 * is a value or a signal, and the client one or a signal of the current one: a change of
 * either, or of a signal the variables read, starts the feed again at page one; with
 * `keepPrevious` the pages of the previous argument stay meanwhile, stale.
 */
export function liveFeed(clients: Clients, compiled: CompiledFeedDefinition, argument: unknown, options: LiveOptions | undefined): LiveFeed<unknown> {
  const { artifact } = compiled;
  const { next: chain, backward } = chainOfDefinition(compiled);
  const query = toDocument(artifact);
  const partial = !!options?.partial;
  const keep = !!options?.keepPrevious;
  const base = withTypenames(artifact, options?.context);
  let state: FeedState = LOADING;
  let observers = 0;
  let disposed = false;
  let computing = false;
  let mocked: MockedState | undefined;
  /** The feed running while observed, and what it runs for. */
  let current: { client: Client; key: number; arg: unknown; run: PagesRun } | undefined;
  /** Stops following the client, the argument and the signals the variables read. */
  let unfollow: (() => void) | undefined;
  /** What the last run asked, to tell why the next one's first page is sent. */
  let lastAsked: { client: Client; variables: Record<string, unknown> } | undefined;

  const publish = (next: FeedState) => {
    if (next === state) return;
    state = next;
    batch(() => {
      pages.write(next.pages);
      hasMore.write(next.hasMore);
      loading.write(next.loading);
      error.write(next.error);
    });
  };

  /** What the running feed shows now; the previous argument's pages while its first page loads (`keepPrevious`). */
  const update = () => {
    const run = current;
    if (!run || disposed || mocked) return;
    let view: PagesView;
    try {
      view = run.run.read();
    } catch (thrown) {
      refreshing.write(false);
      // A page function or the next function threw: the feed shows why.
      publish({ ...state, loading: false, error: feedError(artifact, query, new CombinedError({ networkError: thrown instanceof Error ? thrown : new Error(String(thrown)) }), 'page') });
      return;
    }
    if (!view.values) {
      // The first page is on its way, or failed: the previous argument's pages stay, stale (`keepPrevious`).
      const kept = keep && state.pages.length && !view.error ? { ...state, loading: true, stale: true } : undefined;
      refreshing.write(false);
      publish(kept ?? { pages: NO_PAGES, hasMore: false, loading: view.loading, error: view.error, errors: NO_ERRORS, stale: false });
      return;
    }
    refreshing.write(view.refreshing);
    const same = state.pages === view.values && state.hasMore === view.hasMore && state.loading === view.loading && state.error === view.error &&
      state.stale === view.stale && state.errors === view.errors;
    if (!same) publish({ pages: view.values, hasMore: view.hasMore, loading: view.loading, error: view.error, errors: view.errors, stale: view.stale });
  };

  /** The callbacks of the feed for an argument: what the compiled definition does with a page parameter. */
  const callbacksOf = (arg: unknown) => ({
    variables: (param: unknown) => compiled.variables(param, arg) as readonly [Record<string, unknown>, unknown],
    page: (root: unknown, param: unknown) => compiled.read(root, param, arg),
    next: (page: unknown, param: unknown) => chain(page, param),
  });

  /** Starts the feed for a client and an argument, unless it runs for them already. */
  const switchTo = (client: Client | null, arg: unknown, asked: { variables: Record<string, unknown>; key: number } | { thrown: Error } | undefined) => {
    if (disposed || mocked) return;
    if (current && client === current.client && asked && 'key' in asked && asked.key === current.key && sameParam(arg, current.arg)) return;
    current?.run.stop();
    current = undefined;
    if (!client) {
      lastAsked = undefined;
      publish(NOTHING);
      return;
    }
    if (!asked || 'thrown' in asked) {
      publish({ ...NOTHING, error: asked && feedError(artifact, query, new CombinedError({ networkError: asked.thrown }), 'arguments') });
      return;
    }
    // Why its first page is sent: it started, the client changed, or the arguments did.
    const before = lastAsked;
    lastAsked = { client, variables: asked.variables };
    const why = before === undefined
      ? { reason: 'mount' as const, cause: { name: artifact.name } }
      : before.client !== client
        ? { reason: 'client' as const, cause: { name: artifact.name } }
        : (() => { const changed = changedNames(before.variables, asked.variables); return { reason: changedBy(artifact, changed), cause: { name: artifact.name, variables: changed } }; })();
    if (!keep || before?.client !== client) publish(LOADING);
    // A preload of the first page stands in for its request; one that failed is asked again.
    const preload = preloaded(client, asked.key);
    if (preload) consumePreload(client, asked.key);
    const policy = preload === 'failed' ? 'network-only' : options?.requestPolicy;
    const context = policy ? { ...base, requestPolicy: policy } : base;
    const entry = { client, key: asked.key, arg, run: undefined as unknown as PagesRun };
    current = entry;
    entry.run = because(why, () => outsidePages().runPages(client, artifact, callbacksOf(arg), partial, context, () => {
      if (current === entry) update();
    }, backward, callDirectives(options)));
    entry.run.adopt(result);
    if (current === entry) update();
  };

  /** The client and the first page's variables now; in the effect, what they read is followed. */
  const askedNow = (client: Client | null, arg: unknown) => {
    if (!client) return undefined;
    computing = true;
    try {
      directivesOf(client);
      const [variables] = pageVariables(client, compiled, undefined, arg, callDirectives(options));
      return { variables, key: createRequest(query, variables).key };
    } catch (thrown) {
      return { thrown: thrown instanceof Error ? thrown : new Error(String(thrown)) };
    } finally {
      computing = false;
    }
  };

  const begin = () => {
    unfollow = effect(() => {
      const client = isSignal(clients) ? clients.value : clients;
      const arg = isSignal(argument) ? argument.value : argument;
      const asked = askedNow(client, arg);
      untracked(() => switchTo(client, arg, asked));
    });
  };

  const end = () => {
    unfollow?.();
    unfollow = undefined;
    current?.run.stop();
    current = undefined;
    lastAsked = undefined;
    refreshing.write(false);
    // Nothing is on its way any more: the pages shown stay readable. A mock shows what it was given until it is undone.
    if (state.loading && !mocked) publish({ ...state, loading: false });
  };

  const sync = () => {
    if (computing) throw ownRead(artifact.name);
  };
  const watched = () => {
    if (disposed) return;
    observers++;
    if (observers === 1 && !unfollow && !mocked) begin();
  };
  const unwatched = () => {
    if (disposed) return;
    observers--;
    // Deferred, as for a live query: a subscriber that leaves and comes back in the same turn keeps the feed.
    if (observers === 0) queueMicrotask(() => {
      if (observers === 0) end();
    });
  };
  const noFollow = () => {};
  const pages = new Reading<readonly unknown[]>(NO_PAGES, sync, noFollow, watched, unwatched);
  const hasMore = new Reading<boolean>(false, sync, noFollow, watched, unwatched);
  const loading = new Reading<boolean>(true, sync, noFollow, watched, unwatched);
  const error = new Reading<FeedError | undefined>(undefined, sync, noFollow, watched, unwatched);
  /** `isRefreshing(feed)`, not a member of the feed: a page it shows is asked for again (not by `loadMore()` nor a poll). */
  const refreshing = new Reading<boolean>(false, sync, noFollow, watched, unwatched);

  const more = () => (current && !mocked ? current.run.loadMore() : Promise.resolve());
  const members = {
    pages,
    loading,
    error,
    retry: () => (current && !mocked ? current.run.retry() : Promise.resolve()),
    dispose() {
      if (disposed) return;
      end();
      disposed = true;
    },
  };
  // A `{ previous }` feed: the members of its direction (its pages come in list order, see `runPages`).
  const result = (backward
    ? { ...members, hasPrevious: hasMore, loadPrevious: more } satisfies LivePreviousFeed<unknown>
    : { ...members, hasMore, loadMore: more } satisfies LiveFeed<unknown>) as LiveFeed<unknown>;
  registerTarget(result, {
    // `refetch(feed)`: every loaded page again, from the first; the pages stay until they are in.
    refetch: (requestPolicy) => (current && !mocked ? current.run.refetch(requestPolicy) : Promise.resolve()),
    errors: () => state.errors,
    stale: () => state.stale,
    refreshing: () => refreshing.value,
  });
  liveMocks.set(result, (next) => {
    if (disposed) return;
    if (next) {
      // What the test says, as it says it: the pages given, no request.
      unfollow?.();
      unfollow = undefined;
      current?.run.stop();
      current = undefined;
      mocked = next;
      refreshing.write(false);
      const given = Array.isArray(next.data) ? (next.data as readonly unknown[]) : NO_PAGES;
      publish({ pages: given, hasMore: false, loading: next.loading, error: next.error as FeedError | undefined, errors: NO_ERRORS, stale: false });
      return;
    }
    if (!mocked) return;
    mocked = undefined;
    publish(LOADING);
    if (observers > 0) begin();
  });
  return result;
}
