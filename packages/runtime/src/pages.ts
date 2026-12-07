/**
 * `startPages()`: one list read page by page, each page its own request. The compiler
 * turns the first callback into an operation and passes a function that computes a
 * page's variables from its page parameter; the runtime keeps every loaded page
 * subscribed, so the cache refreshes them, and hands out only lists that are
 * consistent: each page's parameter is what the second callback derives from the
 * page before it, and no page comes from a request sent before the request of a
 * page ahead of it.
 */
import { createRequest, type Client, type CombinedError, type DocumentInput, type OperationContext, type OperationResult } from '@urql/core';
import { carried, fromNetwork, missedElsewhere, requestPolicyOf } from './client.ts';
import { errorEntries, NO_ERRORS, queryError } from './errors.ts';
import { markStale, sentVariables } from './guard.ts';
import type { OperationArtifact, Pages, PagesOptions, QueryErrorEntry } from './index.ts';
import * as optimism from './optimistic.ts';

/** What compiled code passes for a page parameter: the page's variables, and the parameter with its default applied. */
export type PageVariables = (param: unknown) => readonly [Record<string, unknown>, unknown];
export type PageCallback = (query: unknown, param: unknown) => unknown;
export type NextCallback = (page: unknown, param: unknown) => unknown;

type RequestPolicy = 'network-only' | 'cache-and-network';

/** What `startPages` needs from the bindings it is part of. */
export interface PagesHost {
  useClient(): Client;
  useState<S>(initial: () => S): readonly [S, (update: (previous: S) => S) => void];
  useEffect(effect: () => () => void, deps: readonly unknown[]): void;
  /** An effect that runs when React or Preact commits the render, before it paints (see `UrqlHooks.useLayoutEffect`). */
  useLayoutEffect(effect: () => () => void, deps: readonly unknown[]): void;
  /** The result for a request, suspending (throwing a promise) until there is one. */
  awaitResult(client: Client, query: DocumentInput, variables: Record<string, unknown>, key: number, context: Partial<OperationContext>): OperationResult;
  /** A mounted call site received a result of the request itself: what `awaitResult` holds for it is let go. */
  release(client: Client, key: number): void;
  /** Every piece of data handed out passes here. */
  handOut(data: unknown, artifact: OperationArtifact, variables: Record<string, unknown>): unknown;
  queryContext(client: Client, artifact: OperationArtifact): Partial<OperationContext>;
  toDocument(artifact: OperationArtifact): DocumentInput;
  /** Whether a request with these variables sends nothing (every root field is excluded). */
  skipped(artifact: OperationArtifact, variables: Record<string, unknown>): boolean;
  /** Whether data fetched with `before` has the shape of data fetched with `after`. */
  sameShape(artifact: OperationArtifact, before: Record<string, unknown>, after: Record<string, unknown>): boolean;
}

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => ((resolve = done), (reject = fail)));
  return { promise, resolve, reject };
}

/** One page of a feed: its parameter, its request and what it last received. */
interface Page {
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
  /** The page `loadMore()` asked for, until it is in or failed. */
  more: Deferred | undefined;
  /** What the first callback made of `good` (with any optimistic overlays applied: `data`), and with which callback. */
  memo?: { good: OperationResult; data: unknown; page: PageCallback; value: unknown };
  /** What the first callback made of `good` itself, while overlays change it: what the chain is decided by. */
  plain?: { good: OperationResult; page: PageCallback; value: unknown };
}

/** A list handed out: it is consistent, and stays on screen until the next consistent one. */
interface Shown {
  values: readonly unknown[];
  hasMore: boolean;
  /**
   * Per value, the page and result it was made of and the data it was made from (the
   * result's data with the optimistic overlays of the time). While the chain is not
   * consistent the list stays, but overlays that change are still applied to it.
   */
  sources: readonly Source[];
}

interface Source {
  page: Page;
  good: OperationResult;
  data: unknown;
}

/** The callbacks of the latest render that used a feed. */
interface Callbacks {
  variables: PageVariables;
  page: PageCallback;
  next: NextCallback;
}

/** A `refetch(feed)` running: every call while it runs shares it. */
interface Refresh extends Deferred {
  /** The clock when it started: the first page must come from a request sent since. */
  stamp: number;
  policy: RequestPolicy;
  error: CombinedError | undefined;
}

/** The pages loaded since the first page, for one client, document and set of variables. Replaced when they change. */
interface Feed {
  client: Client;
  artifact: OperationArtifact;
  query: DocumentInput;
  context: Partial<OperationContext>;
  callbacks: Callbacks;
  pages: Page[];
  shown: Shown | undefined;
  /** `loadMore()` was called and the page after the last one is not requested yet. */
  wanted: Deferred | undefined;
  error: CombinedError | undefined;
  refresh: Refresh | undefined;
  /** Requests whose last result had an error: urql caches one with partial data, so they are asked of the network next. */
  failedKeys: Set<number>;
  /** Mounted: its pages are subscribed and it may send requests. */
  active: boolean;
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
}

/** State a `startPages()` call site keeps across renders. */
interface Site {
  mounted: boolean;
  /** The feed of the render committed last: what is on screen, and what `refetch` and `loadMore` act on. */
  feed: Feed | undefined;
  /** A feed rendered for other variables and not committed yet (a pending React transition). */
  draft: Feed | undefined;
  update(): void;
  loadMore(): Promise<void>;
  last: Pages<unknown> | undefined;
  /** `keepPrevious`: the list on screen before the arguments changed, shown until the new first page is in. */
  previous: { client: Client; shown: Shown; variables: Record<string, unknown>; error: CombinedError | undefined } | undefined;
}

/** What `errorsOf` and `isStale` say about a `Pages` object handed out. */
interface Handed {
  errors: readonly QueryErrorEntry[];
  stale: boolean;
}

/**
 * Whether two page parameters are the same: `Object.is` for primitives, and by
 * structure for arrays and plain objects (a parameter like `{ offset, size }`).
 */
export function sameParam(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!isPlain(a) || !isPlain(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.hasOwn(b, key) && sameParam((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

function isPlain(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === Array.prototype || prototype === null;
}

const NO_ERROR = undefined;

/** The feed behind a `Pages` object handed out, for `insert: { into: feed }`: what each `createPages` knows. */
const feedLookups: ((pages: unknown) => { keys: readonly number[]; hasMore: boolean } | undefined)[] = [];
optimism.setFeedLookup((pages) => {
  for (const lookup of feedLookups) {
    const found = lookup(pages);
    if (found) return found;
  }
  return undefined;
});

export function createPages(host: PagesHost) {
  /** Which call site each `Pages` object handed out belongs to, for `refetch`. */
  const sites = new WeakMap<object, Site>();
  // The pages on screen now, which may be more than when the Pages object was handed out.
  feedLookups.push((pages) => {
    const site = typeof pages === 'object' && pages !== null ? sites.get(pages) : undefined;
    const feed = site?.feed;
    if (!feed?.shown) return undefined;
    return { keys: feed.shown.sources.map((source) => source.page.key), hasMore: feed.shown.hasMore };
  });
  const handed = new WeakMap<object, Handed>();

  /**
   * Orders requests: it advances with every result a page receives, so requests sent
   * together (urql refreshing every page after a mutation) share a time, and a request
   * sent after a page's result arrived has a later one.
   */
  let clock = 0;
  /** When the request a piece of data came from was sent: the cache hands the same data out again. */
  const sentAt = new WeakMap<object, number>();
  const stamp = (data: unknown, fallback: number): number => {
    if (typeof data !== 'object' || data === null) return fallback;
    const known = sentAt.get(data);
    if (known !== undefined) return known;
    sentAt.set(data, fallback);
    return fallback;
  };

  const valueOf = (feed: Feed, page: Page, callbacks: Callbacks): unknown => {
    const good = page.good!;
    // Optimistic overlays patch the page's data; the memo holds while the same ones apply.
    const data = optimism.patch(feed.client, page.key, good.data, feed.artifact.nullable);
    if (page.memo?.good === good && page.memo.data === data && page.memo.page === callbacks.page) return page.memo.value;
    const value = callbacks.page(host.handOut(data, feed.artifact, page.checked), page.param);
    page.memo = { good, data, page: callbacks.page, value };
    return value;
  };

  /**
   * The page's value without optimistic overlays, which the second callback sees: the
   * server decides which pages a feed has, an overlay only changes what they show, so
   * taking it back (a failed mutation) never leaves a page missing.
   */
  const chainOf = (feed: Feed, page: Page, callbacks: Callbacks): unknown => {
    const value = valueOf(feed, page, callbacks);
    const good = page.good!;
    if (page.memo!.data === good.data) return value;
    if (page.plain?.good === good && page.plain.page === callbacks.page) return page.plain.value;
    const plain = callbacks.page(host.handOut(good.data, feed.artifact, page.checked), page.param);
    page.plain = { good, page: callbacks.page, value: plain };
    return plain;
  };

  /** What `valueOf` made the page's value of, right after it did. */
  const sourceOf = (page: Page): Source => ({ page, good: page.good!, data: page.memo!.data });

  /**
   * The list on screen, while the chain is not consistent, with the optimistic overlays
   * as they are now: the same results, so the same pages and `hasMore`, but a value
   * whose overlays changed is made again from its result. The same list when none did.
   */
  const repatched = (feed: Feed, shown: Shown, callbacks: Callbacks): Shown => {
    let sources: Source[] | undefined;
    let values: unknown[] | undefined;
    shown.sources.forEach((source, index) => {
      const { page, good } = source;
      const data = optimism.patch(feed.client, page.key, good.data, feed.artifact.nullable);
      if (data === source.data) return;
      sources ??= [...shown.sources];
      values ??= [...shown.values];
      sources[index] = { page, good, data };
      values[index] = page.good === good && page.memo?.good === good && page.memo.data === data && page.memo.page === callbacks.page
        ? page.memo.value
        : callbacks.page(host.handOut(data, feed.artifact, page.checked), page.param);
    });
    return sources && values ? { values, hasMore: shown.hasMore, sources } : shown;
  };

  const pageFor = (feed: Feed, param: unknown): Page => {
    const [variables, resolved] = feed.callbacks.variables(param);
    const { key } = createRequest(feed.query, variables);
    return {
      param: resolved,
      variables,
      checked: sentVariables(variables),
      key,
      good: undefined,
      sent: clock,
      running: undefined,
      failed: undefined,
      opened: clock,
      subscription: undefined,
      more: undefined,
    };
  };

  const close = (page: Page) => {
    page.subscription?.unsubscribe();
    page.subscription = undefined;
  };

  /** Pages from `from` on are no longer part of the feed. */
  const drop = (feed: Feed, from: number) => {
    for (const page of feed.pages.splice(from)) {
      close(page);
      page.more?.resolve();
    }
  };

  const open = (feed: Feed, page: Page) => {
    if (page.subscription || !feed.active) return;
    // A page without data was asked for when it was made (the first page's request is sent
    // while rendering, before its subscription opens): a `refetch(feed)` started in between
    // must not take that request's answer for its own.
    if (!page.good) page.running ??= page.opened;
    page.opened = clock;
    const request = createRequest(feed.query, page.variables);
    const context = feed.failedKeys.delete(page.key) ? { ...feed.context, requestPolicy: 'network-only' as const } : feed.context;
    const subscription = feed.client.executeQuery(request, context).subscribe((answer) => {
      // Another reader's cache read that missed answers nothing this page asked (see `readCache`).
      if (missedElsewhere(answer, requestPolicyOf(feed.client, request, context.requestPolicy))) return;
      // A cache that kept the data of a result with errors hands them out again (see `carried`).
      const result = carried(feed.client, answer);
      // Late results of a page that was replaced, or of a feed that is no longer on screen.
      if (!feed.active || !feed.pages.includes(page)) return;
      receive(feed, page, result);
    });
    // A cached result arrives while subscribing; the page may be gone by now.
    if (feed.active && feed.pages.includes(page)) page.subscription = subscription;
    else subscription.unsubscribe();
  };

  /** Sends a page's request again; its subscription receives the result. */
  const request = (feed: Feed, page: Page, requestPolicy: RequestPolicy) => {
    page.running ??= clock;
    // The subscription gets the result too; urql shares a request that is in flight.
    void feed.client.query(feed.query, page.variables, { ...feed.context, requestPolicy }).toPromise();
  };

  /**
   * A request for a page failed. Its failure surfaces in `feed.error`, and rejects a
   * running `refetch(feed)`: a failed page stops the chain until `loadMore()` or another
   * refetch asks for it, so the refetch could not complete otherwise. A page `loadMore()`
   * asked for again settles that call too (`deliver`), and the error shows in `feed.error`.
   */
  const fail = (feed: Feed, page: Page, failure: CombinedError) => {
    const error = queryError(feed.artifact, feed.query, failure);
    feed.failedKeys.add(page.key);
    const index = feed.pages.indexOf(page);
    if (!page.good && index >= (feed.shown?.values.length ?? 1)) {
      // A page that was never on screen: the feed ends before it, and `loadMore()` asks again.
      drop(feed, index);
    } else {
      // A page of the list on screen: that list stays, all of it, until the page is in.
      page.failed = error;
    }
    if (feed.refresh) feed.refresh.error ??= error;
    if (!feed.refresh || page.more) feed.error = error;
  };

  const receive = (feed: Feed, page: Page, result: OperationResult) => {
    // Optimistic overlays let go by which request a result answers, so they see each one.
    optimism.received(feed.client, page.key, result);
    if (result.stale) {
      // urql hands out what a page has again, marked stale, when a request for it is
      // sent: a refetch, or the cache refreshing it after a mutation.
      page.running ??= clock;
      return;
    }
    // Whether it answers a request sent for the page, rather than handing out what the page has
    // again. Read from the cache, it answers only the opening read of a page without data: a
    // page that has some was sent for no earlier than what the cache holds (Graphcache hands
    // out the same data as a new object when the subscription opens, after a `refetch(feed)`
    // started), and the request running for it is still on its way.
    const answers = page.running !== undefined && (!page.good || fromNetwork(result));
    const sent = answers ? page.running! : page.good ? page.sent : page.opened;
    if (answers) page.running = undefined;
    clock++;
    if (page === feed.pages[0]) host.release(feed.client, page.key);
    if (result.error && feed.partial && result.data != null) {
      // `partial`: data that came with errors is what the page shows.
      if (page.good?.data !== result.data) {
        page.good = result;
        page.sent = stamp(result.data, sent);
      }
      page.failed = undefined;
    } else if (result.error && (answers || !page.good || result.data !== page.good.data)) {
      // A result with an error never replaces what a page has, and never adds a page,
      // whatever data comes with it: an exchange may hand the page's own data back.
      fail(feed, page, result.error);
    } else if (page.good && result.data === page.good.data) {
      // The same result again, from the cache (a partially failed first page included).
      page.failed = undefined;
    } else if (result.data != null) {
      page.good = result;
      page.sent = stamp(result.data, sent);
      page.failed = undefined;
    }
    settleOutside(feed);
    site(feed)?.update();
  };

  /**
   * Keeps the chain of pages consistent after something arrived: each page's
   * parameter must be what the second callback derives from the page before it, and
   * each page must come from a request sent no earlier than the page before it (an
   * older one may predate a change that moved items across the boundary). Such a page
   * is requested again; a page whose parameter changed is replaced; pages after one
   * that says there are no more are dropped. Requests the page after the last when
   * `loadMore()` asked for it.
   */
  const settle = (feed: Feed) => {
    if (!feed.active) return;
    if (feed.settling) {
      feed.again = true;
      return;
    }
    feed.settling = true;
    try {
      do {
        feed.again = false;
        step(feed);
      } while (feed.again);
    } finally {
      feed.settling = false;
    }
    deliver(feed);
    checkRefresh(feed);
  };

  /**
   * `settle` where nothing would catch what a callback throws (a result arriving, an
   * effect, `loadMore`, `refetch`): the feed keeps the error for its next render, which
   * throws it to the error boundary, and whoever waits on it is done.
   */
  const settleOutside = (feed: Feed) => {
    try {
      settle(feed);
    } catch (error) {
      feed.settling = false;
      feed.thrown ??= { error };
      feed.wanted?.resolve();
      feed.wanted = undefined;
      for (const page of feed.pages) {
        page.more?.resolve();
        page.more = undefined;
      }
      feed.refresh?.reject(error);
      feed.refresh = undefined;
      const owner = site(feed);
      if (owner?.mounted) owner.update();
    }
  };

  /**
   * Settles the `loadMore()` calls whose page can be shown now: it is part of the
   * consistent list. A page that arrived while the pages before it are being refetched
   * waits for them; one that failed, or that waits behind a page that failed (which only
   * `loadMore()` or `refetch(feed)` asks for again), is done.
   */
  const deliver = (feed: Feed) => {
    const failed = feed.pages.some((page) => page.failed);
    if (feed.wanted && failed) {
      // The page after the last waits behind a page that failed, which only the next
      // `loadMore()` asks for again: this one is done.
      feed.wanted.resolve();
      feed.wanted = undefined;
    }
    if (!feed.pages.some((page) => page.more)) return;
    const shown = consistent(feed, feed.callbacks)?.values.length ?? 0;
    let blocked = false;
    feed.pages.forEach((page, index) => {
      blocked ||= !!page.failed;
      const more = page.more;
      if (!more || (!blocked && index >= shown)) return;
      page.more = undefined;
      more.resolve();
    });
  };

  const step = (feed: Feed) => {
    const { pages, callbacks, refresh } = feed;
    const policy: RequestPolicy = refresh ? refresh.policy : 'network-only';
    for (let index = 0; index < pages.length; index++) {
      const page = pages[index]!;
      // A failed page waits for `loadMore()` or `refetch(feed)`; the list on screen stays.
      if (page.failed) return;
      if (!page.good) {
        if (page.running === undefined) request(feed, page, policy);
        return; // the rest is checked once this page is in
      }
      const before = pages[index - 1];
      const behind = before ? page.sent < before.sent : !!refresh && page.sent < refresh.stamp;
      if (behind && page.running === undefined) {
        request(feed, page, policy);
        return;
      }
      const param = callbacks.next(chainOf(feed, page, callbacks), page.param);
      const following = pages[index + 1];
      if (!following) {
        const wanted = feed.wanted;
        if (!wanted) return;
        feed.wanted = undefined;
        if (param == null) return wanted.resolve();
        // Appended now even when this page is being refreshed: if the refresh moves the
        // boundary the new page is replaced, and otherwise requested again once it is behind.
        const added = pageFor(feed, param);
        added.more = wanted;
        pages.push(added);
        open(feed, added);
        return;
      }
      // What a page being refreshed says about the next one waits for the refresh.
      if (page.running !== undefined) continue;
      if (param == null) return drop(feed, index + 1);
      if (!sameParam(param, following.param)) {
        const replacement = pageFor(feed, param);
        replacement.more = following.more;
        close(following);
        pages[index + 1] = replacement;
        open(feed, replacement);
        return;
      }
    }
  };

  /**
   * The list as it is now, when it is consistent with these callbacks: every page in,
   * none being refreshed or failed, none older than the page before it, and each
   * page's parameter derived from the one before. A page that says there are no more
   * ends the list there.
   */
  const consistent = (feed: Feed, callbacks: Callbacks): Shown | undefined => {
    const values: unknown[] = [];
    const sources: Source[] = [];
    const { pages } = feed;
    for (let index = 0; index < pages.length; index++) {
      const page = pages[index]!;
      if (!page.good || page.running !== undefined || page.failed) return undefined;
      const before = pages[index - 1];
      if (before && page.sent < before.sent) return undefined;
      values.push(valueOf(feed, page, callbacks));
      sources.push(sourceOf(page));
      const param = callbacks.next(chainOf(feed, page, callbacks), page.param);
      const following = pages[index + 1];
      if (param == null) return { values, hasMore: false, sources };
      if (!following) return { values, hasMore: true, sources };
      if (!sameParam(param, following.param)) return undefined;
    }
    return undefined;
  };

  /** Settles a running `refetch(feed)`: it failed, or the whole chain is in again since it started. */
  const checkRefresh = (feed: Feed) => {
    const refresh = feed.refresh;
    if (!refresh) return;
    if (refresh.error) {
      feed.refresh = undefined;
      refresh.reject(refresh.error);
      return;
    }
    const first = feed.pages[0];
    if (!first?.good || first.sent < refresh.stamp) return;
    if (consistent(feed, feed.callbacks)?.values.length !== feed.pages.length) return;
    feed.refresh = undefined;
    refresh.resolve();
  };

  /** Which site a feed belongs to, for re-rendering it. */
  const owners = new WeakMap<Feed, Site>();
  const site = (feed: Feed) => owners.get(feed);

  const startFeed = (client: Client, artifact: OperationArtifact, query: DocumentInput, callbacks: Callbacks, partial: boolean): Feed => {
    const feed: Feed = {
      client,
      artifact,
      query,
      context: host.queryContext(client, artifact),
      callbacks,
      pages: [],
      shown: undefined,
      wanted: undefined,
      error: NO_ERROR,
      refresh: undefined,
      failedKeys: new Set(),
      active: false,
      skipped: false,
      partial,
      settling: false,
      again: false,
      thrown: undefined,
    };
    const first = pageFor(feed, undefined);
    feed.pages.push(first);
    feed.skipped = host.skipped(artifact, first.variables);
    return feed;
  };

  /** Whether a feed was loaded with the variables these callbacks ask for. */
  const matches = (feed: Feed | undefined, client: Client, query: DocumentInput, callbacks: Callbacks): feed is Feed => {
    if (!feed || feed.client !== client || feed.query !== query) return false;
    const [first, ...rest] = feed.pages;
    const [variables, param] = callbacks.variables(undefined);
    if (!first || createRequest(query, variables).key !== first.key || !sameParam(param, first.param)) return false;
    return rest.every((page) => createRequest(query, callbacks.variables(page.param)[0]).key === page.key);
  };

  /** Registers a mounted feed for optimistic updates. */
  const watch = (feed: Feed) =>
    optimism.watch(feed.client, {
      typenames: feed.artifact.typenames,
      shown: () => feed.pages.flatMap((page) => (page.good ? [[page.key, page.good.data] as const] : [])),
      loading: (key) => feed.pages.some((page) => page.key === key && (!page.good || page.running !== undefined)),
      changed: () => {
        const owner = site(feed);
        if (owner?.feed !== feed || !patchedAnew(feed)) return;
        // What the pages show changed, not which results they hold: the chain stays as it is.
        settleOutside(feed);
        owner.update();
      },
      reexecute: (key) => {
        const page = feed.pages.find((candidate) => candidate.key === key);
        if (!page || !feed.active) return false;
        request(feed, page, 'network-only');
        return true;
      },
    });

  /** Whether the overlays now patch a page's data, or a result on screen, differently than when it was handed out. */
  const patchedAnew = (feed: Feed): boolean =>
    feed.pages.some((page) => page.good && page.memo && optimism.patch(feed.client, page.key, page.good.data, feed.artifact.nullable) !== page.memo.data) ||
    !!feed.shown?.sources.some((source) => optimism.patch(feed.client, source.page.key, source.good.data, feed.artifact.nullable) !== source.data);

  const activate = (feed: Feed) => {
    // A skipped feed sends nothing; another one starts when the arguments change.
    if (feed.skipped) return;
    feed.active = true;
    for (const page of feed.pages) open(feed, page);
    settleOutside(feed);
  };

  const deactivate = (feed: Feed) => {
    feed.active = false;
    for (const page of feed.pages) close(page);
    // Unmounted, or the feed started over: whoever waits on it is done.
    feed.wanted?.resolve();
    feed.wanted = undefined;
    for (const page of feed.pages) {
      page.more?.resolve();
      page.more = undefined;
      page.running = undefined;
    }
    feed.refresh?.resolve();
    feed.refresh = undefined;
  };

  const loadMore = (site: Site): Promise<void> => {
    const feed = site.feed;
    if (!feed) return Promise.resolve();
    const pending = feed.wanted ?? feed.pages.find((page) => page.more)?.more;
    if (pending) return pending.promise;
    const wanted = deferred();
    const failed = feed.pages.filter((page) => page.failed);
    if (failed.length) {
      // Pages that failed to refresh are asked again first; the list stays until they are in.
      feed.error = NO_ERROR;
      for (const page of failed) {
        page.failed = undefined;
        if (feed.active) request(feed, page, 'network-only');
      }
      failed[0]!.more = wanted;
    } else {
      if (!feed.shown?.hasMore) return Promise.resolve();
      feed.error = NO_ERROR;
      feed.wanted = wanted;
    }
    settleOutside(feed);
    site.update();
    return wanted.promise;
  };

  /**
   * Reloads the feed from its first page: the first page is requested again, and each
   * page after it is then behind the one before it, so it is requested again in turn,
   * with the parameter the refreshed page before it gives. The list on screen stays
   * until the chain is consistent again. Calls while it runs share it.
   */
  const refetchPages = (site: Site, policy: RequestPolicy): Promise<void> => {
    const feed = site.feed;
    // A skipped feed sent nothing, and has nothing to refresh.
    if (!feed || feed.skipped) return Promise.resolve();
    if (feed.refresh) return feed.refresh.promise;
    // A tick of its own: data already in, even when no result advanced the clock since (a
    // feed whose subscriptions have not opened yet), is from before it.
    const refresh: Refresh = { ...deferred(), stamp: ++clock, policy, error: undefined };
    feed.refresh = refresh;
    feed.error = NO_ERROR;
    for (const page of feed.pages) page.failed = undefined;
    settleOutside(feed);
    return refresh.promise;
  };

  const startPages = (
    artifact: OperationArtifact,
    variables: PageVariables,
    page: PageCallback,
    next: NextCallback,
    options?: PagesOptions,
  ): Pages<unknown> => {
    const client = host.useClient();
    const [, setVersion] = host.useState(() => 0);
    const [site] = host.useState<Site>(() => {
      const created: Site = {
        mounted: false,
        feed: undefined,
        draft: undefined,
        update: () => {
          if (created.mounted) setVersion((version) => version + 1);
        },
        loadMore: () => loadMore(created),
        last: undefined,
        previous: undefined,
      };
      return created;
    });
    // A callback threw while the feed settled outside rendering: it goes to the error boundary.
    const crashed = site.feed?.thrown ?? site.draft?.thrown;
    if (crashed) throw crashed.error;
    const partial = !!options?.partial;
    const query = host.toDocument(artifact);
    const callbacks: Callbacks = { variables, page, next };
    // The committed feed, or the one a render for these variables already started;
    // a feed for other variables starts over. Nothing committed changes while rendering.
    let feed = matches(site.feed, client, query, callbacks) ? site.feed : matches(site.draft, client, query, callbacks) ? site.draft : undefined;
    if (!feed) {
      feed = startFeed(client, artifact, query, callbacks, partial);
      owners.set(feed, site);
      site.draft = feed;
    }
    feed.partial = partial;
    const current = feed;
    // What this render made of the feed, committed with it: a render React does not commit
    // (a pending transition) must not change the callbacks `loadMore`, `refetch` and the
    // pages' subscriptions go by, nor the list they keep on screen.
    const rendered: { callbacks: Callbacks; shown: Shown | undefined } = { callbacks, shown: undefined };
    host.useLayoutEffect(() => {
      site.feed = current;
      if (site.draft === current) site.draft = undefined;
      return () => {};
    }, [site, current]);
    host.useLayoutEffect(() => {
      current.callbacks = rendered.callbacks;
      if (rendered.shown) current.shown = rendered.shown;
      return () => {};
    }, [current, rendered]);
    host.useEffect(() => {
      site.mounted = true;
      activate(current);
      // Preact runs effects after paint: an overlay that changed what the pages show since
      // the render (a mutation's result) could not re-render a site that was not mounted.
      if (patchedAnew(current)) site.update();
      return () => {
        site.mounted = false;
        deactivate(current);
      };
    }, [site, current]);
    host.useLayoutEffect(() => watch(current), [current]);
    // The second callback runs with this render's closure: when what it says about the
    // loaded pages changed (a lower cap), the chain is reloaded or cut where it differs.
    host.useEffect(() => {
      settleOutside(current);
      return () => {};
    }, [current, next]);

    if (feed.skipped) {
      // Every root field of the first page is excluded: nothing is sent, and there are no pages.
      site.previous = undefined;
      return handOutPages(site, { values: [], hasMore: false, sources: [] }, false, NO_ERROR, false);
    }

    // The first page suspends, like `startQuery()`; later pages arrive through their subscriptions.
    const first = feed.pages[0]!;
    if (!first.good) {
      let result: OperationResult;
      try {
        result = host.awaitResult(client, query, first.variables, first.key, feed.context);
      } catch (thrown) {
        // `keepPrevious`: the list of the previous arguments stays while the first page of
        // these loads, when it has the same shape. The site renders again once it is in.
        // Only a list of this client: under another one (a `Provider` switch) nothing of it stays.
        const previous = site.previous?.client === client ? site.previous : undefined;
        const committed = site.feed?.client === client ? site.feed : undefined;
        const shown = previous?.shown ?? (committed !== feed ? committed?.shown : undefined);
        const before = previous?.variables ?? committed?.pages[0]?.variables;
        if (options?.keepPrevious && thrown instanceof Promise && shown && before && host.sameShape(artifact, before, first.variables)) {
          site.previous = { client, shown, variables: before, error: previous?.error ?? committed?.error };
          void thrown.then(() => site.update());
          return handOutPages(site, shown, true, site.previous.error, true);
        }
        throw thrown;
      }
      if (result.error && (result.data == null || !partial)) throw queryError(artifact, query, result.error);
      if (result.data == null) throw new Error(`nogql: ${artifact.name} returned no data.`);
      first.good = result;
      // Sent when the feed started: a `refetch(feed)` started since does not take it for its answer.
      first.sent = stamp(result.data, first.opened);
    }
    site.previous = undefined;
    const now = consistent(feed, callbacks);
    const before = feed.shown;
    let shown: Shown;
    if (now) {
      const same = before && before.hasMore === now.hasMore && before.values.length === now.values.length &&
        before.values.every((value, index) => value === now.values[index]);
      shown = same ? before : now;
    } else if (before) {
      shown = repatched(feed, before, callbacks);
    } else {
      // The first page is in, so the feed has been consistent at least with that page alone.
      shown = {
        values: [valueOf(feed, first, callbacks)],
        hasMore: next(chainOf(feed, first, callbacks), first.param) != null,
        sources: [sourceOf(first)],
      };
    }
    rendered.shown = shown;
    const loading = !!feed.wanted || feed.pages.some((candidate) => !!candidate.more);
    return handOutPages(site, shown, loading, feed.error, false);
  };

  /** The `Pages` object for a list: the one handed out last when nothing changed. */
  const handOutPages = (site: Site, shown: Shown, loading: boolean, error: CombinedError | undefined, stale: boolean): Pages<unknown> => {
    const last = site.last;
    for (const value of shown.values) markStale(value, stale);
    if (last && last.pages === shown.values && last.hasMore === shown.hasMore && last.loading === loading && last.error === error &&
      handed.get(last)?.stale === stale) {
      return last;
    }
    const pages: Pages<unknown> = { pages: shown.values, hasMore: !stale && shown.hasMore, loading, error, loadMore: site.loadMore };
    const feed = site.feed ?? site.draft;
    const errors = feed?.partial ? shown.sources.flatMap((source) => errorEntries(feed.query, source.good.error)) : [];
    handed.set(pages, { errors: errors.length ? Object.freeze(errors) : NO_ERRORS, stale });
    sites.set(pages, site);
    site.last = pages;
    return pages;
  };

  return {
    startPages,
    /** `errorsOf` for a `Pages` object: the errors of the pages it shows (with `partial`); undefined for anything else. */
    errorsOf(target: unknown): readonly QueryErrorEntry[] | undefined {
      return typeof target === 'object' && target !== null ? handed.get(target)?.errors : undefined;
    },
    /** `isStale` for a `Pages` object; undefined for anything else. */
    isStale(target: unknown): boolean | undefined {
      return typeof target === 'object' && target !== null ? handed.get(target)?.stale : undefined;
    },
    /** `refetch` for a `Pages` object `startPages()` returned; undefined for anything else. */
    refetcher(target: unknown): ((requestPolicy: RequestPolicy) => Promise<void>) | undefined {
      const site = typeof target === 'object' && target !== null ? sites.get(target) : undefined;
      return site && ((requestPolicy) => refetchPages(site, requestPolicy));
    },
  };
}
