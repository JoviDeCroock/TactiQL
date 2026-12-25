/**
 * What a call site does with its feed: starts it, mounts and unmounts it, registers it for
 * optimistic updates, and runs `loadMore()`, `feed.retry()`, `refetch(feed)` and `pollInterval`.
 */
import * as optimism from '../views.ts';
import { type Client, createRequest, type DocumentInput } from '@urql/core';
import type { OperationArtifact } from '../index.ts';
import { askedOwn, type DirectiveValues, valuesSentBy, withDirectives } from '../directives.ts';
import { followParts } from '../parts-slot.ts';
import { because, currentReason, requestOnItsWay } from '../reasons.ts';
import { feedError } from '../errors.ts';
import { lastWrite } from '../ledger.ts';
import { now } from '../clock.ts';
import type { PagesSource, RequestPolicy } from '../pages.ts';
import { type Callbacks, deferred, type Deferred, type Feed, NO_ERROR, type Page, type Pager, type Refresh, type Site } from './feed.ts';
import { sameParam } from './lists.ts';
import { chainOf, shownData } from './values.ts';
import { close, consistency, open, pageFor, pageWhy, request, type Why } from './requests.ts';
import { settleOutside, site } from './settle.ts';
import { resultFor } from './nested.ts';

/**
 * A feed's callbacks whose every page is sent with the values of the config's operation directives
 * they were made with: the client's then, each argument of the call's `directives` option in their
 * place. Made per render: a loadMore() sends what the committed render showed page one in, and a
 * render after `api.setDirectives()` starts the feed over with the new values.
 */
export function sendingDirectives(client: Client, artifact: OperationArtifact, callbacks: Callbacks, override?: DirectiveValues): Callbacks {
  if (!artifact.directives) return callbacks;
  const { variables } = callbacks;
  const sent = valuesSentBy(client, artifact, override);
  // What the variables carry already (a routed feed's: the values its parent was sent with) stays.
  return { ...callbacks, variables: (param) => { const [values, resolved] = variables(param); return [askedOwn({ ...withDirectives(values, artifact, sent), ...values }, override), resolved]; } };
}

export const startFeed = (pager: Pager, client: Client, artifact: OperationArtifact, query: DocumentInput, callbacks: Callbacks, partial: boolean, backward: boolean, source?: PagesSource): Feed => {
  const feed: Feed = {
    pager,
    client,
    artifact,
    query,
    context: pager.host.queryContext(client, artifact),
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
    overlapped: false,
    backward,
    parts: !!artifact.parts?.length && typeof window !== 'undefined',
    nested: artifact.feed && source ? { ...artifact.feed, source: source.value, results: new WeakMap(), shown: new WeakMap(), wrapped: new WeakMap() } : undefined,
  };
  // Followed before its first request is sent, so that request's first payload is seen.
  if (feed.parts) followParts(client);
  const first = pageFor(feed, undefined);
  feed.pages.push(first);
  if (feed.nested) {
    // Page one is the parent's: in, with nothing sent for it.
    first.given = true;
    first.good = resultFor(feed, feed.nested, source!.value);
    return feed;
  }
  feed.skipped = pager.host.skipped(artifact, first.variables);
  return feed;
};

/** Whether a feed was loaded with the variables these callbacks ask for. */
export const matches = (feed: Feed | undefined, client: Client, query: DocumentInput, callbacks: Callbacks, backward: boolean): feed is Feed => {
  if (!feed || feed.client !== client || feed.query !== query || feed.backward !== backward) return false;
  const [first, ...rest] = feed.pages;
  const [variables, param] = callbacks.variables(undefined);
  if (!first || createRequest(query, variables).key !== first.key || !sameParam(param, first.param)) return false;
  return rest.every((page) => createRequest(query, callbacks.variables(page.param)[0]).key === page.key);
};

/** Registers a mounted feed for optimistic updates. */
export const watch = (feed: Feed) => {
  feed.pager.mounted.add(feed);
  const stop = optimism.watch(feed.client, {
    typenames: feed.artifact.typenames,
    // What a mutation's result must carry for the pages not to be asked again (see refetch-rule.ts).
    places: feed.artifact,
    stableUnder: () => feed.stableUnder,
    // Page one handed over by the parent is the parent query's to show, patch and refresh.
    // The list of the previous arguments shown meanwhile (`keepPrevious`) is on screen too.
    shown: () => [
      ...feed.pages.flatMap((page) => (page.good && !page.given ? [[page.key, page.good.data] as const] : [])),
      ...(keptFor(feed)?.shown.sources.flatMap((source) => (source.page.given ? [] : [[source.page.key, source.good.data] as const])) ?? []),
    ],
    loading: (key) => feed.pages.some((page) => page.key === key && (!page.good || page.running !== undefined)),
    // A later page on its way (`loadMore()`): its answer may predate a mutation that settles
    // meanwhile, whose patch then holds it too (it shows nothing of the feed yet).
    replacing: () => feed.pages.flatMap((page) => (!page.good && !page.given ? [page.key] : [])),
    // A page's new result waits until the chain is consistent: the list on screen shows the one before.
    holds: (key) => !!feed.shown?.sources.some((source) => source.page.key === key && !source.page.given && source.good !== source.page.good),
    changed: () => {
      const owner = site(feed);
      const kept = keptFor(feed);
      if (owner?.feed !== feed || !(patchedAnew(feed) || kept?.shown.sources.some((source) => shownData(kept.feed, source.page, source.good) !== source.data))) return;
      // What the pages show changed, not which results they hold: the chain stays as it is.
      settleOutside(feed);
      owner.update();
    },
    reexecute: (key) => {
      const page = feed.pages.find((candidate) => candidate.key === key);
      if (!page || !feed.active) return false;
      // Page one handed over by the parent is the parent's query's to refresh: it is a view
      // of its own, and its new data hands over a new page one (see `adopt`).
      if (page.given) return true;
      request(feed, page, 'network-only', currentReason() ?? { reason: 'stale', cause: { name: 'patch' } });
      return true;
    },
  });
  return () => {
    stop();
    feed.pager.mounted.delete(feed);
  };
};

/** The list of the previous arguments the feed's call site shows while its first page loads (`keepPrevious`). */
const keptFor = (feed: Feed) => {
  const owner = site(feed);
  return owner?.feed === feed || owner?.draft === feed ? owner.previous : undefined;
};

/** Whether the overlays now patch a page's data, or a result on screen, differently than when it was handed out. */
export const patchedAnew = (feed: Feed): boolean =>
  feed.pages.some((page) => page.good && page.memo && shownData(feed, page, page.good) !== page.memo.data) ||
  !!feed.shown?.sources.some((source) => shownData(feed, source.page, source.good) !== source.data);

export const activate = (feed: Feed) => {
  // A skipped feed sends nothing; another one starts when the arguments change.
  if (feed.skipped) return;
  feed.active = true;
  for (const page of feed.pages) open(feed, page);
  settleOutside(feed);
};

export const deactivate = (feed: Feed) => {
  feed.active = false;
  feed.gapped = undefined;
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

export const loadMore = (site: Site): Promise<void> => {
  const feed = site.feed;
  if (!feed) return Promise.resolve();
  if (feed.lost) {
    // No route to read later pages by (see `routeOf`): the feed says so, and sends nothing.
    const lost = feedError(feed.artifact, feed.query, feed.lost, 'page');
    if (feed.shown?.hasMore && feed.error !== lost) {
      feed.error = lost;
      site.update();
    }
    return Promise.resolve();
  }
  const pending = feed.wanted ?? feed.pages.find((page) => page.more)?.more;
  if (pending) return pending.promise;
  const wanted = deferred();
  if (askFailed(feed, wanted, (page) => pageWhy(feed, page.param))) {
    // Pages that failed to refresh are asked again first; the list stays until they are in.
  } else {
    if (!feed.shown?.hasMore) return Promise.resolve();
    feed.error = NO_ERROR;
    feed.wanted = wanted;
    askRemoved(feed);
  }
  settleOutside(feed);
  site.update();
  return wanted.promise;
};

/**
 * A feed paged by offsets (its next page parameter is a number) whose loaded page holds a row that a remove the server
 * confirmed hides: that page is from before the removal, the server's rows after the row have moved up by one since,
 * and the next offset would skip one. The page is asked again before the next one (the pages after it follow, each
 * behind the one before: see `step`). Pages by cursor name the next page by an item, which a removal does not move.
 * Page one a parent handed over is the parent's to ask.
 */
const askRemoved = (feed: Feed) => {
  const { pages } = feed;
  const last = pages.at(-1);
  if (!feed.active || feed.refresh || !last?.good || pages.some((page) => page.running !== undefined || page.failed || !page.good)) return;
  if (typeof feed.callbacks.next(chainOf(feed, last, feed.callbacks), last.param) !== 'number') return;
  const index = pages.findIndex((page) => !page.given && optimism.removedIn(feed.client, page.key, page.good!.data));
  if (index < 0) return;
  feed.gapped = true;
  request(feed, pages[index]!, 'network-only', consistency(feed, index, 'removed'));
};

/** Asks the pages that failed again, the first of them settling `wanted`; false when none failed. */
const askFailed = (feed: Feed, wanted: Deferred, why: (page: Page) => Why): boolean => {
  const failed = feed.pages.filter((page) => page.failed);
  if (!failed.length) return false;
  feed.error = NO_ERROR;
  for (const page of failed) {
    page.failed = undefined;
    if (feed.active) request(feed, page, 'network-only', why(page));
  }
  failed[0]!.more = wanted;
  return true;
};

/**
 * `feed.retry()`: does again what failed (`feed.error.during`), and nothing when nothing
 * did. A page `loadMore()` asked for is asked again as `loadMore()` asks; a refresh
 * (`refetch(feed)`, `pollInterval`) runs again from page one, once: under a poll it is no
 * second timer, the poll's ticks go on as before; a page the feed or the cache asked again
 * (`consistency`, `mutation`, `cache`, `stale`) is asked again. Never rejects: a failure
 * shows in `feed.error` again.
 */
export const retry = (site: Site): Promise<void> => {
  const feed = site.feed;
  const during = feed?.error?.during;
  if (!feed || !during) return Promise.resolve();
  if (during === 'page') return loadMore(site);
  const again: Why = { reason: 'refetch', cause: { name: 'retry' } };
  if (during === 'refetch' || during === 'poll') {
    const done = because(again, () => refetchPages(site, 'network-only'));
    site.update();
    return done.catch(() => {
      // It shows in `feed.error`.
    });
  }
  const pending = feed.wanted ?? feed.pages.find((page) => page.more)?.more;
  if (pending) return pending.promise;
  const wanted = deferred();
  if (!askFailed(feed, wanted, () => again)) {
    // The page that failed was never on screen and was dropped: the feed ends before it.
    feed.error = NO_ERROR;
    wanted.resolve();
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
export const refetchPages = (site: Site, policy: RequestPolicy): Promise<void> => {
  const feed = site.feed;
  // A skipped feed sent nothing, and has nothing to refresh.
  if (!feed || feed.skipped) return Promise.resolve();
  if (feed.lost) {
    feed.error = feedError(feed.artifact, feed.query, feed.lost, 'refetch');
    site.update();
    return Promise.reject(feed.lost);
  }
  const since = lastWrite(feed.client);
  const replaced = feed.refresh;
  if (replaced && replaced.since >= since) {
    // One the feed started itself (overlapping pages) is this call's from now on.
    replaced.asked = true;
    return replaced.promise;
  }
  // A tick of its own: data already in, even when no result advanced the clock since (a
  // feed whose subscriptions have not opened yet), is from before it.
  const refresh: Refresh = { ...deferred(), stamp: ++feed.pager.clock, since, policy, error: undefined, asked: true };
  // The client wrote since the running one started: what it waits for may not show the
  // write. This one replaces it, and its callers wait for this one (as `refetch(query)`).
  if (replaced) refresh.promise.then(replaced.resolve, replaced.reject);
  feed.refresh = refresh;
  feed.error = NO_ERROR;
  feed.strayed = false;
  for (const page of feed.pages) {
    page.failed = undefined;
    // A request of the page on its way (a fetch elsewhere, the cache asking again: urql
    // handed the page's result out again as stale) is shared, as `refetch(query)` shares
    // one, when it was sent after the client's last write: its answer counts as the
    // refresh's, and nothing more is sent for the page. One the replaced refresh sent is
    // asked again now; urql forwards it although the key is on its way (see ledger.ts).
    if (page.running === undefined) continue;
    if (requestOnItsWay(feed.client, page.key)) page.running = refresh.stamp;
    else if (replaced) page.running = undefined;
  }
  settleOutside(feed);
  return refresh.promise;
};

/**
 * `pollInterval`: refreshes the feed every `interval` milliseconds while it is shown and
 * the page is visible, as a mutation's refresh does: every loaded page, each object once,
 * the list on screen kept until they are in. A tick while `loadMore()`, a refresh or a
 * page's request runs is skipped. A failure shows in `feed.error` and the next tick asks
 * again; a poll that succeeds clears it. When the page becomes visible again after an
 * interval passed, it refreshes at once.
 */
export const poll = (site: Site, feed: Feed, interval: number | undefined): (() => void) => {
  if (!interval || interval <= 0 || !Number.isFinite(interval)) return () => {};
  const doc = typeof document === 'undefined' ? undefined : (document as { visibilityState?: string; addEventListener?: Function; removeEventListener?: Function });
  const visible = () => doc?.visibilityState !== 'hidden';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let stopped = false;
  let last = now();
  const schedule = (delay: number) => {
    if (stopped || busy || timer !== undefined) return;
    timer = setTimeout(tick, Math.max(0, delay));
  };
  const tick = () => {
    timer = undefined;
    // A hidden page waits; becoming visible resumes it.
    if (stopped || !visible()) return;
    last = now();
    const running = feed.refresh || feed.wanted || feed.pages.some((page) => page.more || page.running !== undefined);
    if (site.feed !== feed || !feed.active || feed.skipped || feed.lost || feed.thrown || running) return schedule(interval);
    const refresh: Refresh = { ...deferred(), stamp: ++feed.pager.clock, since: lastWrite(feed.client), policy: 'network-only', error: undefined, poll: true };
    feed.refresh = refresh;
    for (const page of feed.pages) page.failed = undefined;
    busy = true;
    refresh.promise
      .then(() => {
        // In again: what failed before does not any more.
        if (feed.error !== NO_ERROR && !feed.pages.some((page) => page.failed)) {
          feed.error = NO_ERROR;
          site.update();
        }
      }, () => {
        // It shows in `feed.error`, and the next poll asks again.
      })
      .finally(() => {
        busy = false;
        schedule(interval - (now() - last));
      });
    // From a timer, so no caller's reason: every page it asks for, the first included, is the poll's.
    because({ reason: 'refetch', cause: { name: 'poll' } }, () => settleOutside(feed));
  };
  const onVisibility = () => {
    if (!visible() || busy) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    schedule(interval - (now() - last));
  };
  doc?.addEventListener?.('visibilitychange', onVisibility);
  schedule(interval);
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    doc?.removeEventListener?.('visibilitychange', onVisibility);
  };
};
