/**
 * `startPages()`: one list read page by page, each page its own request. The compiler
 * turns the first callback into an operation and passes a function that computes a
 * page's variables from its page parameter; the runtime keeps every loaded page
 * subscribed, so the cache refreshes them, and hands out only lists that are
 * consistent: each page's parameter is what the second callback derives from the
 * page before it, and no page comes from a request sent before the request of a
 * page ahead of it.
 */
import * as optimism from './views.ts';
import type { Client, CombinedError, DocumentInput, OperationContext, OperationResult } from '@urql/core';
import type { OperationArtifact, QueryErrorEntry } from './index.ts';
import type { FeedError } from './errors.ts';
import type { Feed, Pager } from './pages/feed.ts';
import { givenPage, listKey } from './pages/nested.ts';
import { refetchPages } from './pages/site.ts';
import { startPages } from './pages/start-pages.ts';
import { runPages } from './pages/run-pages.ts';

export { sameParam } from './pages/lists.ts';

/** What compiled code passes for a page parameter: the page's variables, and the parameter with its default applied. */
export type PageVariables = (param: unknown) => readonly [Record<string, unknown>, unknown];
export type PageCallback = (query: unknown, param: unknown) => unknown;
export type NextCallback = (page: unknown, param: unknown) => unknown;

/**
 * The third argument of `startPages()`: the function that gives the parameter of the page
 * after one (`next`, a function alone meaning `{ next }`), or `{ previous }` for a feed read
 * toward its start (a chat opened at its newest message). One direction per feed.
 */
export type PagesThen = NextCallback | { readonly next?: NextCallback | undefined; readonly previous?: NextCallback | undefined };

/**
 * The chain function of a feed and its direction. A `{ previous }` feed is the same chain of
 * pages as a forward one (page one, then each page the function gives a parameter for), with
 * its output in list order: the pages it loaded later are earlier in the list, so they come
 * first in `pages`. Undefined when the argument is neither form.
 */
export function directionOf(then: unknown): { next: NextCallback; backward: boolean } | undefined {
  if (typeof then === 'function') return { next: then as NextCallback, backward: false };
  if (typeof then !== 'object' || then === null) return undefined;
  const { next, previous } = then as { next?: unknown; previous?: unknown };
  if (typeof next === 'function' && typeof previous === 'function') {
    throw new Error('tactiql: a feed pages one way for now: startPages() takes { next } or { previous }, not both. ' +
      'For a list read both ways from a cursor, start two feeds, one each way, and show them one after the other.');
  }
  if (typeof previous === 'function') return { next: previous as NextCallback, backward: true };
  if (typeof next === 'function') return { next: next as NextCallback, backward: false };
  return undefined;
}

export type RequestPolicy = 'network-only' | 'cache-and-network';

declare const process: { env: { NODE_ENV?: string } };

/** What a feed whose first page comes with its parent passes: the parent's data it reads page one from. */
export interface PagesSource {
  value: unknown;
}

/** What `startPages` needs from the bindings it is part of. */
export interface PagesHost {
  useClient(entry: string): Client;
  useState<S>(initial: () => S): readonly [S, (update: (previous: S) => S) => void];
  useEffect(effect: () => () => void, deps: readonly unknown[]): void;
  /** An effect that runs when React or Preact commits the render, before it paints (see `UrqlHooks.useLayoutEffect`). */
  useLayoutEffect(effect: () => () => void, deps: readonly unknown[]): void;
  /**
   * The result for a request, suspending (throwing a promise) until there is one. With the
   * artifact of an operation with parts (in the browser), its first payload is one.
   */
  awaitResult(client: Client, query: DocumentInput, variables: Record<string, unknown>, key: number, context: Partial<OperationContext>, parts?: OperationArtifact): OperationResult;
  /** The error of a first page that failed, which goes on polling with a `pollInterval` (see bindings/polling.ts). */
  failedLoad(request: { artifact: OperationArtifact; client: Client; query: DocumentInput; variables: Record<string, unknown>; key: number; context: Partial<OperationContext> }, error: CombinedError, interval: number | undefined, fails: (result: OperationResult) => boolean): Error;
  /** A mounted call site received a result of the request itself: what `awaitResult` holds for it is let go. */
  release(client: Client, key: number): void;
  /**
   * Holds what `awaitResult` read for the request, without subscribing to it (a client without a
   * cache sends a request each time something subscribes): its latest result, and each later one.
   */
  held(client: Client, key: number, listener: (result: OperationResult) => void): { latest: OperationResult | undefined; stop(): void };
  /** Every piece of data handed out passes here. */
  handOut(data: unknown, artifact: OperationArtifact, variables: Record<string, unknown>): unknown;
  queryContext(client: Client, artifact: OperationArtifact): Partial<OperationContext>;
  toDocument(artifact: OperationArtifact): DocumentInput;
  /** Whether a request with these variables sends nothing (every root field is excluded). */
  skipped(artifact: OperationArtifact, variables: Record<string, unknown>): boolean;
  /** Whether data fetched with `before` has the shape of data fetched with `after`. */
  sameShape(artifact: OperationArtifact, before: Record<string, unknown>, after: Record<string, unknown>): boolean;
  /**
   * The errors of the query result a nested feed's parent object is part of, whose path is
   * inside the list `list` (a response key) of that object: page one's errors.
   */
  parentErrors(client: Client, object: object, list: string): { error: CombinedError; entries: readonly QueryErrorEntry[] } | undefined;
  /** Whether the object is part of data a query shows for its previous arguments (`keepPrevious`). */
  parentStale(client: Client, object: object): boolean;
  /** The `context.tactiql.id` of the operation whose answer a query rendered the object from. */
  parentTag(client: Client, object: object): number | undefined;
  /** React: whether this render hydrates the server's HTML (or runs on the server); a hook, called every render. */
  useHydrating?(): boolean;
}

/** What a feed run outside rendering shows now (see `runPages`). */
export interface PagesView {
  /** The consistent list; undefined until the first page is in. */
  readonly values: readonly unknown[] | undefined;
  /** The chain goes on: a page after the last one loaded (`hasMore`), or for a `{ previous }` feed before the first one shown (`hasPrevious`). */
  readonly hasMore: boolean;
  /** `{ previous }`: `values` are in list order, and `hasMore` is `hasPrevious`. */
  readonly backward: boolean;
  /** A page `loadMore()` asked for is on its way, or the first page is. */
  readonly loading: boolean;
  readonly error: FeedError | undefined;
  /** The errors of the pages it shows (`partial`). */
  readonly errors: readonly QueryErrorEntry[];
  /** Its pages overlapped and are asked for again: what shows may change. */
  readonly stale: boolean;
  /** A page it shows is asked for again, not by `loadMore()` nor a poll: `isRefreshing(feed)`. */
  readonly refreshing: boolean;
}

/** A feed run outside rendering: `api.live()` of a feed definition (see `runPages`). */
export interface PagesRun {
  /** The key of its first page's request. */
  readonly key: number;
  read(): PagesView;
  loadMore(): Promise<void>;
  retry(): Promise<void>;
  refetch(policy: RequestPolicy): Promise<void>;
  /** `insert: { into: target }` and `remove: { from: target }` go to this feed. */
  adopt(target: object): void;
  /** Stops it for good: its pages are let go, and whoever waits on it is done. */
  stop(): void;
}

/** The feed behind a `Pages` object handed out, for `insert: { into: feed }`: what each `createPages` knows. */
const feedLookups: ((pages: unknown) => optimism.FeedInfo | undefined)[] = [];
/** The mounted feeds that show the list whose first page has this key: what each `createPages` knows. */
const showingLookups: ((client: Client, first: number) => optimism.FeedInfo[])[] = [];
optimism.setFeedLookup(
  (pages) => {
    for (const lookup of feedLookups) {
      const found = lookup(pages);
      if (found) return found;
    }
    return undefined;
  },
  (client, first) => showingLookups.flatMap((lookup) => lookup(client, first)),
);

/** The list a feed shows now, as an insert's or a remove's destination. */
const infoOf = (feed: Feed): optimism.FeedInfo | undefined => {
  if (!feed.shown) return undefined;
  const within = feed.nested?.path.join('.');
  const list = feed.nested && listKey(feed);
  const given = list ? givenPage(feed, list) : undefined;
  const owe = (key: number, tag: number) => void (feed.owed = { key, tag });
  return { owe, keys: feed.shown.sources.map((source) => source.page.key), hasMore: feed.shown.hasMore, ...(feed.backward ? { backward: true, appends: typeof feed.pages[0]?.param !== 'number' } : {}), ...(within ? { within } : {}), ...(list ? { list } : {}), ...(given ? { given } : {}) };
};

export function createPages(host: PagesHost) {
  const pager: Pager = {
    host,
    sites: new WeakMap(),
    mounted: new Set(),
    places: new WeakMap(),
    handed: new WeakMap(),
    clock: 0,
    sentAt: new WeakMap(),
    lostDocuments: new WeakMap(),
  };
  const { sites, mounted, handed } = pager;
  // The pages on screen now, which may be more than when the Pages object was handed out.
  feedLookups.push((pages) => {
    const site = typeof pages === 'object' && pages !== null ? sites.get(pages) : undefined;
    return site?.feed ? infoOf(site.feed) : undefined;
  });
  showingLookups.push((client, first) =>
    [...mounted].flatMap((feed) => {
      if (feed.client !== client || feed.shown?.sources[0]?.page.key !== first) return [];
      const info = infoOf(feed);
      return info ? [info] : [];
    }));
  return {
    startPages: startPages.bind(null, pager),
    runPages: runPages.bind(null, pager),
    /** `errorsOf` for a `Pages` object: the errors of the pages it shows (with `partial`); undefined for anything else. */
    errorsOf(target: unknown): readonly QueryErrorEntry[] | undefined {
      return typeof target === 'object' && target !== null ? handed.get(target)?.errors : undefined;
    },
    /** `isStale` for a `Pages` object; undefined for anything else. */
    isStale(target: unknown): boolean | undefined {
      return typeof target === 'object' && target !== null ? handed.get(target)?.stale : undefined;
    },
    /** `isRefreshing` for a `Pages` object; undefined for anything else. */
    isRefreshing(target: unknown): boolean | undefined {
      return typeof target === 'object' && target !== null ? handed.get(target)?.refreshing : undefined;
    },
    /** `refetch` for a `Pages` object `startPages()` returned; undefined for anything else. */
    refetcher(target: unknown): ((requestPolicy: RequestPolicy) => Promise<void>) | undefined {
      const site = typeof target === 'object' && target !== null ? sites.get(target) : undefined;
      return site && ((requestPolicy) => refetchPages(site, requestPolicy));
    },
  };
}
