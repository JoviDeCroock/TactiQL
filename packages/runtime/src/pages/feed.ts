/**
 * What a feed is made of: its pages, the list it shows, the `refetch(feed)` running, the call site
 * that shows it, and the Pager the feeds of one `createPages` share (see pages.ts).
 */
import type * as optimism from '../views.ts';
import type { Client, CombinedError, DocumentInput, OperationContext, OperationResult } from '@urql/core';
import type { OperationArtifact, Pages, QueryErrorEntry } from '../index.ts';
import type { FeedError } from '../errors.ts';
import type { RequestTag } from '../reasons.ts';
import type { RouteNote } from '../routes.ts';
import type { NextCallback, PageCallback, PagesHost, PageVariables, RequestPolicy } from '../pages.ts';

export interface Deferred<T = void> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

export function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => ((resolve = done), (reject = fail)));
  return { promise, resolve, reject };
}

/** One page of a feed: its parameter, its request and what it last received. */
export interface Page {
  param: unknown;
  variables: Record<string, unknown>;
  /**
   * The variables as the page's request sends them, copied when it is made (in
   * development): the development check compares what the page's callbacks read with
   * these, so an object changed in place while the page loads is not compared with itself.
   */
  checked: Record<string, unknown>;
  key: number;
  /** The latest result with data and without an error; undefined until the first. */
  good: OperationResult | undefined;
  /** When the request `good` came from was sent, on the feed clock. */
  sent: number;
  /** When the request running for this page was sent; undefined when none is. */
  running: number | undefined;
  /**
   * The last request for this page failed. The page keeps what it had (or, if it never
   * loaded, holds its place) and is asked again by `loadMore()` or `refetch(feed)`.
   */
  failed: CombinedError | undefined;
  /** When the subscription was opened: what a page's first result was sent at. */
  opened: number;
  subscription: { unsubscribe(): void } | undefined;
  /** Page one held on a client without a cache (see `open`): subscribed to once asked again. */
  held?: boolean;
  /** Why it is to be asked again, when that was said between the commit that shows the feed and its effects: sent as they open it (see `open`). */
  early?: Omit<RequestTag, 'id'> | undefined;
  /** The page `loadMore()` asked for, until it is in or failed. */
  more: Deferred | undefined;
  /** What the first callback made of `good` (with any optimistic overlays applied: `data`), and with which callback. */
  memo?: { good: OperationResult; data: unknown; page: PageCallback; value: unknown };
  /** What the first callback made of `good` itself, while overlays change it: what the chain is decided by. */
  plain?: { good: OperationResult; page: PageCallback; value: unknown };
  /** What the first callback made of the page's data without the objects shown before it (see `distinct`), and of which. */
  distinct?: { data: unknown; removed: string; page: PageCallback; value: unknown };
  /**
   * The first page of a nested feed as its parent handed it over: `good.data` is the
   * parent's data under the path of the pages operation (see `resultFor` in pages/nested.ts), and nothing is
   * sent for it until `refetch(feed)` asks for it through the pages operation.
   */
  given: boolean;
}

/** A list handed out: it is consistent, and stays on screen until the next consistent one. */
export interface Shown {
  values: readonly unknown[];
  hasMore: boolean;
  /**
   * Per value, the page and result it was made of and the data it was made from (the
   * result's data with the optimistic overlays of the time). While the chain is not
   * consistent the list stays, but overlays that change are still applied to it.
   */
  sources: readonly Source[];
}

export interface Source {
  page: Page;
  good: OperationResult;
  data: unknown;
  /** What the first callback made of `data`, before the objects shown earlier in the list were left out (see `distinct`). */
  raw: unknown;
}

/** The callbacks of the latest render that used a feed. */
export interface Callbacks {
  variables: PageVariables;
  page: PageCallback;
  next: NextCallback;
}

/** A `refetch(feed)` running: every call while it runs shares it. */
export interface Refresh extends Deferred {
  /** The clock when it started: the first page must come from a request sent since. */
  stamp: number;
  /**
   * The client's last write (a mutation sent or settled) when it started: its pages settle only
   * with answers to requests sent after it (see ledger.ts). A call after a later write
   * replaces it.
   */
  since: number;
  policy: RequestPolicy;
  error: CombinedError | undefined;
  /** Started by the feed itself, because its pages overlapped (see `checkOverlap`): `isStale` meanwhile. */
  overlap?: boolean;
  /**
   * A `refetch(feed)` waits on it (it started it, or joined one the feed started itself): a
   * failure rejects that call. Nobody waits on one the feed started itself: its failure
   * shows in `feed.error`, and `refetch(feed)` asks again.
   */
  asked?: boolean;
  /** Started by `pollInterval`: its requests say so; nobody waits on it either. */
  poll?: boolean;
}

/** The pages loaded since the first page, for one client, document and set of variables. Replaced when they change. */
export interface Feed {
  /** The `createPages` that started it. */
  pager: Pager;
  client: Client;
  artifact: OperationArtifact;
  /** `stableUnder`: the fields of its items whose change does not move one (see refetch-rule.ts). */
  stableUnder?: readonly string[] | undefined;
  query: DocumentInput;
  context: Partial<OperationContext>;
  callbacks: Callbacks;
  pages: Page[];
  shown: Shown | undefined;
  /** `loadMore()` was called and the page after the last one is not requested yet. */
  wanted: Deferred | undefined;
  /** What failed last, and during what (see `FeedError`): `feed.error`, and what `feed.retry()` does again. */
  error: FeedError | undefined;
  refresh: Refresh | undefined;
  /** Requests whose last result had an error: urql caches one with partial data, so they are asked of the network next. */
  failedKeys: Set<number>;
  /** Why a render asked for page one, when it replaced a feed of other variables: its subscription says the same. */
  replaced?: Omit<RequestTag, 'id'>;
  /** Mounted: its pages are subscribed and it may send requests. */
  active: boolean;
  /**
   * False from the commit that removes or hides the feed's call site until one shows it again:
   * an ask again of its pages is kept back meanwhile (see `holdOnScreen`). Undefined for a feed
   * outside rendering (`api.live()`), which is always on screen.
   */
  onScreen?: boolean;
  /** Stops its registration for optimistic updates (see `watch`), while a committed render shows it. */
  unwatch?: () => void;
  /** Its `pollInterval`'s timer, while a committed render shows it with its data (see `poll`). */
  polling?: { site: Site; interval: number | undefined; stop: () => void };
  /** Its first page is excluded by its conditions: nothing is sent, and it has no pages. */
  skipped: boolean;
  /** `partial`: a page whose data came with errors shows it. */
  partial: boolean;
  settling: boolean;
  again: boolean;
  /**
   * What a callback threw while the feed settled outside rendering (a page arrived): the
   * development check of a stale argument, or a bug. The next render throws it to the
   * error boundary.
   */
  thrown: { error: unknown } | undefined;
  /** Set for a feed whose first page comes with its parent (`startPages(issue, (issue, after) => ...)`). */
  nested: Nested | undefined;
  /** Its pages overlapped and were asked for again: until they stop overlapping, they are not asked again (see `checkOverlap`). */
  overlapped: boolean;
  /** `loadMore()` asked a page that lost a row again (see `askRemoved`): the next page waits until no page is on its way. */
  gapped?: boolean;
  /**
   * An insert went into the page with this key (see `owe` in list-overlays.ts): the pages after
   * it are asked again once it has an answer to a request sent after the mutation was called (its
   * tag), whatever members it brings. Nothing asked them with their old parameters meanwhile.
   */
  owed?: { key: number; tag: number } | undefined;
  /** Development: the merged-pages warning was given (see `warnMergedPages`). */
  warnedMerged?: boolean;
  /**
   * A nested feed read again by the path its parent's query took (`via: 'path'`) whose page
   * one carries no note of that query (see routes.ts): what `loadMore()` and `refetch(feed)` fail with.
   */
  lost?: CombinedError | undefined;
  /** Its route led a later page to no entity, or to another one: `feed.error` says so until a refetch. */
  strayed?: boolean;
  /**
   * `{ previous }`: the chain runs toward the list's start. `pages` stays in load order (page
   * one first, the anchor); what is handed out is in list order, the last page loaded first.
   */
  backward: boolean;
  /**
   * Its operation has parts (`<Later>` in its rows, see parts.ts), in the browser: a page's first
   * load shows its first payload and each part as it comes; a page asked again shows what its
   * response brings once complete.
   */
  parts: boolean;
}

/** A feed whose first page is part of its parent's data; later pages are read through the pages operation. */
export interface Nested {
  /** Response keys from the pages operation's root to the entity, and its key fields. */
  path: readonly string[];
  keys: readonly string[];
  type: string;
  via: string;
  /** The parent's data page one was last made of. */
  source: unknown;
  /** Page one's result for each object of the parent's data (without overlays), so that its memos hold across renders. */
  results: WeakMap<object, OperationResult>;
  /** Page one's data as the parent shows it now, overlays applied, for each such result (see `shownData`). */
  shown: WeakMap<OperationResult, unknown>;
  /** The data above the entity for each object the parent showed, so that it is the same object every time. */
  wrapped: WeakMap<object, unknown>;
  /** `via: 'path'`: what the parent's result noted on page one's object (see routes.ts). */
  note?: RouteNote | undefined;
}

/** State a `startPages()` call site keeps across renders. */
export interface Site {
  mounted: boolean;
  /** The feed of the render committed last: what is on screen, and what `refetch` and `loadMore` act on. */
  feed: Feed | undefined;
  /** A feed rendered for other variables and not committed yet (a pending React transition). */
  draft: Feed | undefined;
  update(): void;
  loadMore(): Promise<void>;
  retry(): Promise<void>;
  last: Pages<unknown> | undefined;
  /** `keepPrevious`: the list on screen before the arguments changed, shown until the new first page is in. */
  previous: { client: Client; feed: Feed; shown: Shown; variables: Record<string, unknown>; error: FeedError | undefined } | undefined;
}

/**
 * What the feeds of one `createPages` share: the bindings they render with, the clock that
 * orders their requests, and what it knows of the `Pages` objects and data it handed out.
 */
export interface Pager {
  readonly host: PagesHost;
  /** Which call site each `Pages` object handed out belongs to, for `refetch`. */
  readonly sites: WeakMap<object, Site>;
  /** The feeds mounted now (see `watch`). */
  readonly mounted: Set<Feed>;
  /** Where the parent's query has the object page one of a nested feed without key fields came with. */
  readonly places: WeakMap<object, optimism.Place>;
  readonly handed: WeakMap<object, Handed>;
  /**
   * Orders requests: it advances with every result a page receives, so requests sent
   * together (urql refreshing every page after a mutation) share a time, and a request
   * sent after a page's result arrived has a later one.
   */
  clock: number;
  /** When the request a piece of data came from was sent: the cache hands the same data out again. */
  readonly sentAt: WeakMap<object, number>;
  /** The document of a feed whose route is lost (see `routeOf`): nothing is ever sent with it. */
  readonly lostDocuments: WeakMap<OperationArtifact, DocumentInput>;
}

/** What `errorsOf`, `isStale` and `isRefreshing` say about a `Pages` object handed out. */
interface Handed {
  errors: readonly QueryErrorEntry[];
  stale: boolean;
  refreshing: boolean;
}

export const NO_ERROR = undefined;
