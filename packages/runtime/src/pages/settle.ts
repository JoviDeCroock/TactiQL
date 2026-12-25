/**
 * Keeping the chain of pages consistent after something arrived: pages asked again, replaced or
 * dropped, `loadMore()` and `refetch(feed)` settled, overlapping pages asked again once.
 */
import * as optimism from '../views.ts';
import { lastWrite } from '../ledger.ts';
import { tagOf } from '../reasons.ts';
import type { RequestPolicy } from '../pages.ts';
import { deferred, type Feed, type Refresh, type Shown, type Site } from './feed.ts';
import { sameParam } from './lists.ts';
import { chainOf, consistent, overlapping, warnMergedPages } from './values.ts';
import { close, consistency, drop, open, pageFor, pageWhy, request } from './requests.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * Pages that overlap ask for the loaded pages again, once: the list on screen shows each
 * object once meanwhile (`isStale(feed)` is true), and when the pages still overlap after
 * that, it stays so. A list that stops overlapping may ask again when it overlaps anew.
 */
const checkOverlap = (feed: Feed) => {
  if (!feed.active || feed.refresh || !feed.artifact.keys) return;
  const now = consistent(feed, feed.callbacks);
  if (now?.values.length !== feed.pages.length) return;
  if (!overlapping(feed)) {
    feed.overlapped = false;
    return;
  }
  if (feed.overlapped) return;
  feed.overlapped = true;
  if (process.env.NODE_ENV !== 'production') warnMergedPages(feed);
  // The list is consistent as it is, each object once: it shows while the pages are asked for again.
  show(feed, now);
  const refresh: Refresh = { ...deferred(), stamp: ++feed.pager.clock, since: lastWrite(feed.client), policy: 'network-only', error: undefined, overlap: true };
  refresh.promise.catch(() => {
    // Nobody waits on it: a failure shows in `feed.error`.
  });
  feed.refresh = refresh;
  settleOutside(feed);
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
  checkOverlap(feed);
};

/**
 * `settle` where nothing would catch what a callback throws (a result arriving, an
 * effect, `loadMore`, `refetch`): the feed keeps the error for its next render, which
 * throws it to the error boundary, and whoever waits on it is done.
 */
export const settleOutside = (feed: Feed) => {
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
      if (page.running === undefined) request(feed, page, policy, page.more ? pageWhy(feed, page.param) : consistency(feed, index, 'order'));
      return; // the rest is checked once this page is in
    }
    const before = pages[index - 1];
    const behind = before ? page.sent < before.sent : !!refresh && page.sent < refresh.stamp;
    if (behind && page.running === undefined) {
      request(feed, page, policy, before ? consistency(feed, index, index === 1 ? 'page one changed' : 'order') : refresh?.overlap ? consistency(feed, index, 'overlap') : undefined);
      return;
    }
    const param = callbacks.next(chainOf(feed, page, callbacks), page.param);
    const following = pages[index + 1];
    if (!following) {
      const wanted = feed.wanted;
      if (!wanted) return;
      // Its offset counts from pages asked again after a removal: once they are in, or it would be asked twice.
      if (feed.gapped && pages.some((each) => each.running !== undefined)) return;
      feed.gapped = undefined;
      feed.wanted = undefined;
      if (param == null) return wanted.resolve();
      // Appended now even when this page is being refreshed: if the refresh moves the
      // boundary the new page is replaced, and otherwise requested again once it is behind.
      const added = pageFor(feed, param);
      added.more = wanted;
      pages.push(added);
      open(feed, added, { ...pageWhy(feed, param), after: tagOf(page.good.operation)?.id });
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
      open(feed, replacement, consistency(feed, index + 1, 'next parameter changed'));
      return;
    }
  }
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
export const owners = new WeakMap<Feed, Site>();
export const site = (feed: Feed) => owners.get(feed);

/**
 * The list on screen is now this one: overlays held over the pages it held back (see
 * `holds` in `watch`) are reviewed against the results it shows now.
 */
export const show = (feed: Feed, shown: Shown) => {
  const before = feed.shown;
  feed.shown = shown;
  if (before === shown || !before?.sources.some((source) => source.page.good !== source.good)) return;
  optimism.displayed(feed.client, shown.sources.flatMap((source) => (source.page.given || source.good !== source.page.good ? [] : [[source.page.key, source.good.data] as const])));
};
