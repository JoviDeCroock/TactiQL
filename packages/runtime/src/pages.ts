/**
 * `startPages()`: one list read page by page, each page its own request. The compiler
 * turns the first callback into an operation and passes a function that computes a
 * page's variables from its page parameter; the runtime keeps every loaded page
 * subscribed, so the cache refreshes them, and hands out only lists that are
 * consistent: each page's parameter is what the second callback derives from the
 * page before it.
 */
import { createRequest, type Client, type CombinedError, type DocumentInput, type OperationContext, type OperationResult } from '@urql/core';
import type { OperationArtifact, Pages } from './index.ts';
import * as optimism from './optimistic.ts';

/** What compiled code passes for a page parameter: the page's variables, and the parameter with its default applied. */
export type PageVariables = (param: unknown) => readonly [Record<string, unknown>, unknown];
export type PageCallback = (query: unknown, param: unknown) => unknown;
export type NextCallback = (page: unknown, param: unknown) => unknown;

/** What `startPages` needs from the bindings it is part of. */
export interface PagesHost {
  useClient(): Client;
  useState<S>(initial: () => S): readonly [S, (update: (previous: S) => S) => void];
  useEffect(effect: () => () => void, deps: readonly unknown[]): void;
  /** An effect that runs as the component commits (see `UrqlHooks.useLayoutEffect`). */
  useCommitEffect(effect: () => () => void, deps: readonly unknown[]): void;
  /** The result for a request, suspending (throwing a promise) until there is one. */
  awaitResult(client: Client, query: DocumentInput, variables: Record<string, unknown>, key: number, context: Partial<OperationContext>): OperationResult;
  /** Every piece of data handed out passes here. */
  handOut(data: unknown, artifact: OperationArtifact): unknown;
  queryContext(artifact: OperationArtifact): Partial<OperationContext>;
  toDocument(artifact: OperationArtifact): DocumentInput;
}

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

/** One page of a feed: its parameter, its request and what it last received. */
interface Page {
  param: unknown;
  variables: Record<string, unknown>;
  key: number;
  /** The latest result with data; undefined until the first one. */
  good: OperationResult | undefined;
  /** Whether `good` is being refreshed (urql re-emits it marked stale meanwhile). */
  stale: boolean;
  subscription: { unsubscribe(): void } | undefined;
  /** The page `loadMore()` asked for, until it is in or failed. */
  more: Deferred | undefined;
  /** What the first callback made of `good` (with any optimistic overlays applied: `data`), and with which callback. */
  memo?: { good: OperationResult; data: unknown; page: PageCallback; value: unknown };
}

/** A list handed out: it is consistent, and stays on screen until the next consistent one. */
interface Shown {
  values: readonly unknown[];
  hasMore: boolean;
}

/** The pages loaded since the first page, for one set of variables. Replaced when they change. */
interface Feed {
  pages: Page[];
  shown: Shown | undefined;
  /** `loadMore()` was called and the page after the last one is not requested yet. */
  wanted: Deferred | undefined;
  error: CombinedError | undefined;
  /** Refetches running: the list on screen stays until they are done. */
  refetching: number;
  settling: boolean;
  again: boolean;
}

/** State a `startPages()` call site keeps across renders. */
interface Site {
  mounted: boolean;
  feed: Feed | undefined;
  client: Client;
  artifact: OperationArtifact;
  query: DocumentInput;
  context: Partial<OperationContext>;
  /** The callbacks of the latest render. */
  variables: PageVariables;
  page: PageCallback;
  next: NextCallback;
  update(): void;
  loadMore(): Promise<void>;
  last: Pages<unknown> | undefined;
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

export function createPages(host: PagesHost) {
  /** Which call site each `Pages` object handed out belongs to, for `refetch`. */
  const sites = new WeakMap<object, Site>();

  const valueOf = (site: Site, page: Page): unknown => {
    const good = page.good!;
    const data = optimism.patch(site.client, page.key, good.data);
    if (page.memo?.good === good && page.memo.data === data && page.memo.page === site.page) return page.memo.value;
    const value = site.page(host.handOut(data, site.artifact), page.param);
    page.memo = { good, data, page: site.page, value };
    return value;
  };

  const pageFor = (site: Site, param: unknown): Page => {
    const [variables, resolved] = site.variables(param);
    const { key } = createRequest(site.query, variables);
    return { param: resolved, variables, key, good: undefined, stale: false, subscription: undefined, more: undefined };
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

  const open = (site: Site, feed: Feed, page: Page) => {
    if (page.subscription) return;
    const request = createRequest(site.query, page.variables);
    const subscription = site.client.executeQuery(request, site.context).subscribe((result) => {
      // Late results of a page that was replaced, or of a feed that started over.
      if (site.feed !== feed || !feed.pages.includes(page)) return;
      receive(site, feed, page, result);
    });
    // A cached result arrives while subscribing; the page may be gone by now.
    if (feed.pages.includes(page) && site.feed === feed) page.subscription = subscription;
    else subscription.unsubscribe();
  };

  const receive = (site: Site, feed: Feed, page: Page, result: OperationResult) => {
    optimism.received(site.client, page.key, result);
    if (result.data != null) {
      page.good = result;
      page.stale = !!result.stale;
    } else if (result.error) {
      if (page.good) {
        // A refresh that failed: the page keeps what it had.
        page.stale = false;
      } else {
        // The page never loaded: the feed ends before it, and `loadMore()` retries.
        const index = feed.pages.indexOf(page);
        feed.error = result.error;
        drop(feed, index);
      }
    }
    if (page.good && !page.stale && page.more) {
      const more = page.more;
      page.more = undefined;
      settle(site, feed);
      site.update();
      more.resolve();
      return;
    }
    settle(site, feed);
    site.update();
  };

  /**
   * Keeps the chain of pages consistent after something arrived: each page's
   * parameter must be what the second callback derives from the page before it. A
   * page whose parameter changed (an item was inserted or removed before it) is
   * requested again with the new one; pages after one that says there are no more
   * are dropped. Requests the page after the last when `loadMore()` asked for it.
   */
  const settle = (site: Site, feed: Feed) => {
    if (feed.settling) {
      feed.again = true;
      return;
    }
    feed.settling = true;
    try {
      do {
        feed.again = false;
        step(site, feed);
      } while (feed.again);
    } finally {
      feed.settling = false;
    }
  };

  const step = (site: Site, feed: Feed) => {
    const { pages } = feed;
    for (let index = 0; index < pages.length; index++) {
      const page = pages[index]!;
      if (!page.good) return; // the rest is checked once this page is in
      const param = site.next(valueOf(site, page), page.param);
      const following = pages[index + 1];
      if (!following) {
        const wanted = feed.wanted;
        if (!wanted) return;
        feed.wanted = undefined;
        if (param === undefined) return wanted.resolve();
        const added = pageFor(site, param);
        added.more = wanted;
        pages.push(added);
        if (site.mounted) open(site, feed, added);
        return;
      }
      if (param === undefined) return drop(feed, index + 1);
      if (!sameParam(param, following.param)) {
        const replacement = pageFor(site, param);
        replacement.more = following.more;
        close(following);
        pages[index + 1] = replacement;
        if (site.mounted) open(site, feed, replacement);
        return;
      }
    }
  };

  /** The list as it is now, if it is consistent and every page is in and not being refreshed. */
  const consistent = (site: Site, feed: Feed): Shown | undefined => {
    const values: unknown[] = [];
    let hasMore = false;
    const { pages } = feed;
    for (let index = 0; index < pages.length; index++) {
      const page = pages[index]!;
      if (!page.good || page.stale) return undefined;
      const value = valueOf(site, page);
      values.push(value);
      const param = site.next(value, page.param);
      const following = pages[index + 1];
      if (!following) hasMore = param !== undefined;
      else if (param === undefined || !sameParam(param, following.param)) return undefined;
    }
    return { values, hasMore };
  };

  const startFeed = (site: Site): Feed => ({
    pages: [pageFor(site, undefined)],
    shown: undefined,
    wanted: undefined,
    error: NO_ERROR,
    refetching: 0,
    settling: false,
    again: false,
  });

  /** Whether the latest render asks for other variables than the feed was loaded with (`listId` changed). */
  const changed = (site: Site, feed: Feed): boolean => {
    const [first, ...rest] = feed.pages;
    const [variables, param] = site.variables(undefined);
    if (!first || createRequest(site.query, variables).key !== first.key || !sameParam(param, first.param)) return true;
    return rest.some((page) => createRequest(site.query, site.variables(page.param)[0]).key !== page.key);
  };

  /** Registers a mounted feed for optimistic updates. */
  const watch = (site: Site, feed: Feed) =>
    optimism.watch(site.client, {
      shown: () => feed.pages.flatMap((page) => (page.good ? [[page.key, page.good.data] as const] : [])),
      loading: (key) => feed.pages.some((page) => page.key === key && (!page.good || page.stale)),
      changed: () => {
        if (site.feed !== feed) return;
        const changed = feed.pages.some((page) => page.good && page.memo && optimism.patch(site.client, page.key, page.good.data) !== page.memo.data);
        if (changed) {
          settle(site, feed);
          site.update();
        }
      },
      reexecute: (key) => {
        const page = feed.pages.find((candidate) => candidate.key === key);
        if (page) void site.client.query(site.query, page.variables, { ...site.context, requestPolicy: 'network-only' }).toPromise();
      },
    });

  const activate = (site: Site, feed: Feed) => {
    site.mounted = true;
    for (const page of feed.pages) open(site, feed, page);
    settle(site, feed);
  };

  const deactivate = (site: Site, feed: Feed) => {
    site.mounted = false;
    for (const page of feed.pages) close(page);
    // Unmounted, or the feed started over: whoever waits on a page of it is done.
    feed.wanted?.resolve();
    feed.wanted = undefined;
    for (const page of feed.pages) {
      page.more?.resolve();
      page.more = undefined;
    }
  };

  const loadMore = (site: Site): Promise<void> => {
    const feed = site.feed;
    if (!feed) return Promise.resolve();
    const pending = feed.wanted ?? feed.pages.find((page) => page.more)?.more;
    if (pending) return pending.promise;
    if (!feed.shown?.hasMore) return Promise.resolve();
    feed.error = NO_ERROR;
    const wanted = deferred();
    feed.wanted = wanted;
    if (site.mounted) settle(site, feed);
    site.update();
    return wanted.promise;
  };

  /**
   * Reloads the feed from its first page, page by page, as many pages as are on
   * screen (fewer when the list got shorter). The pages' own subscriptions receive
   * the new results and catch up; the list on screen stays until they are done.
   */
  const refetchPages = async (site: Site, requestPolicy: 'network-only' | 'cache-and-network'): Promise<void> => {
    const feed = site.feed;
    if (!feed) return;
    const count = Math.max(feed.shown?.values.length ?? 0, 1);
    feed.refetching++;
    try {
      let param: unknown = undefined;
      for (let index = 0; index < count; index++) {
        const [variables, resolved] = site.variables(param);
        const result = await site.client.query(site.query, variables, { ...site.context, requestPolicy }).toPromise();
        if (result.error) throw result.error;
        if (site.feed !== feed) return;
        const key = createRequest(site.query, variables).key;
        param = site.next(site.page(host.handOut(optimism.patch(site.client, key, result.data), site.artifact), resolved), resolved);
        if (param === undefined) break;
      }
    } finally {
      feed.refetching--;
      if (site.mounted && site.feed === feed) {
        settle(site, feed);
        site.update();
      }
    }
  };

  const startPages = (
    artifact: OperationArtifact,
    variables: PageVariables,
    page: PageCallback,
    next: NextCallback,
  ): Pages<unknown> => {
    const client = host.useClient();
    const [, setVersion] = host.useState(() => 0);
    const [site] = host.useState<Site>(() => {
      const created: Site = {
        mounted: false,
        feed: undefined,
        client,
        artifact,
        query: undefined!,
        context: undefined!,
        variables,
        page,
        next,
        update: () => {
          if (created.mounted) setVersion((version) => version + 1);
        },
        loadMore: () => loadMore(created),
        last: undefined,
      };
      return created;
    });
    const query = host.toDocument(artifact);
    const clientChanged = site.client !== client || site.query !== query;
    Object.assign(site, { client, artifact, query, context: host.queryContext(artifact), variables, page, next });
    if (!site.feed || clientChanged || changed(site, site.feed)) site.feed = startFeed(site);
    const feed = site.feed;
    host.useEffect(() => {
      activate(site, feed);
      return () => deactivate(site, feed);
    }, [site, feed]);
    host.useCommitEffect(() => watch(site, feed), [site, feed]);

    // The first page suspends, like `startQuery()`; later pages arrive through their subscriptions.
    const first = feed.pages[0]!;
    if (!first.good) {
      const result = host.awaitResult(client, query, first.variables, first.key, site.context);
      if (result.data == null) throw result.error ?? new Error(`nogql: ${artifact.name} returned no data.`);
      first.good = result;
    }
    // A refetch swaps the list once it is done; until then the list on screen stays.
    const now = !feed.refetching || !feed.shown ? consistent(site, feed) : undefined;
    if (now) {
      const before = feed.shown;
      const same = before && before.hasMore === now.hasMore && before.values.length === now.values.length &&
        before.values.every((value, index) => value === now.values[index]);
      if (!same) feed.shown = now;
    }
    // The first page is in, so the feed has been consistent at least with that page alone.
    const shown = (feed.shown ??= { values: [valueOf(site, first)], hasMore: site.next(valueOf(site, first), first.param) !== undefined });
    const loading = !!feed.wanted || feed.pages.some((candidate) => !!candidate.more);
    const last = site.last;
    if (last && last.pages === shown.values && last.hasMore === shown.hasMore && last.loading === loading && last.error === feed.error) {
      return last;
    }
    const pages: Pages<unknown> = { pages: shown.values, hasMore: shown.hasMore, loading, error: feed.error, loadMore: site.loadMore };
    sites.set(pages, site);
    site.last = pages;
    return pages;
  };

  return {
    startPages,
    /** `refetch` for a `Pages` object `startPages()` returned; undefined for anything else. */
    refetcher(target: unknown): ((requestPolicy: 'network-only' | 'cache-and-network') => Promise<void>) | undefined {
      const site = typeof target === 'object' && target !== null ? sites.get(target) : undefined;
      return site && ((requestPolicy) => refetchPages(site, requestPolicy));
    },
  };
}
