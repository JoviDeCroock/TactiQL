/**
 * A page's requests: the page made for a parameter, its subscription, a request sent again, and
 * what an answer does to the page (when it counts as sent, a failure, an insert's answer).
 */
import * as optimism from '../views.ts';
import { type CombinedError, createRequest, type OperationContext, type OperationResult } from '@urql/core';
import { sentVariables, unguarded } from '../guard.ts';
import { because, currentReason, type RequestTag, tagOf } from '../reasons.ts';
import { partsMissing } from '../parts-slot.ts';
import { answerOf, cachelessFrom, cachePartial, carried, emptyFailure, fromNetwork, missedElsewhere, readCache, requestPolicyOf } from '../client.ts';
import { answeredSince, holdOnScreen } from '../ledger.ts';
import { feedError, type FeedFailure, queryError } from '../errors.ts';
import { pageError } from '../parts.ts';
import type { RequestPolicy } from '../pages.ts';
import type { Feed, Page, Pager } from './feed.ts';
import { hasLaterPages, isPageOne, reconcile } from './values.ts';
import { settleOutside, site } from './settle.ts';
import { strayed } from './nested.ts';

export const stamp = (pager: Pager, data: unknown, fallback: number): number => {
  if (typeof data !== 'object' || data === null) return fallback;
  const known = pager.sentAt.get(data);
  if (known !== undefined) return known;
  pager.sentAt.set(data, fallback);
  return fallback;
};

export const pageFor = (feed: Feed, param: unknown): Page => {
  const [variables, resolved] = feed.callbacks.variables(param);
  const { key } = createRequest(feed.query, variables);
  return {
    param: resolved,
    variables,
    checked: sentVariables(variables),
    key,
    good: undefined,
    sent: feed.pager.clock,
    running: undefined,
    failed: undefined,
    opened: feed.pager.clock,
    subscription: undefined,
    more: undefined,
    given: false,
  };
};

export const close = (page: Page) => {
  page.subscription?.unsubscribe();
  page.subscription = undefined;
};

/** Pages from `from` on are no longer part of the feed. */
export const drop = (feed: Feed, from: number) => {
  for (const page of feed.pages.splice(from)) {
    close(page);
    page.more?.resolve();
  }
};

export type Why = Omit<RequestTag, 'id'>;
/** A `<Later>` in a page's rows retrying (the page is asked again), and `feed.retry()`: `refetch: retry`. */
export const RETRY: Why = { reason: 'refetch', cause: { name: 'retry' } };
/** Why a page `loadMore()` (or `loadPrevious()`) asked for is sent: `page`, with the direction of a `{ previous }` feed. */
export const pageWhy = (feed: Feed, param: unknown): Why =>
  ({ reason: 'page', cause: { name: feed.artifact.name, param, ...(feed.backward ? { direction: 'previous' as const } : {}) } });
/**
 * Runs `start` with the operations it starts tagged as a page of the feed, for `why` (see
 * reasons.ts), or for what the caller is doing (a mount, a `refetch(feed)`).
 */
export const asking = <T,>(feed: Feed, why: Why | undefined, start: () => T): T =>
  because({ ...(why ?? currentReason() ?? { reason: 'mount', cause: { name: feed.artifact.name } }), page: true }, start);

/** Why the page at `index` is asked for again to keep the pages one list, after the page before it changed. */
export const consistency = (feed: Feed, index: number, rule: string): Why => {
  const before = feed.pages[index - 1];
  const after = before?.given ? givenBy(feed) : tagOf(before?.good?.operation)?.id;
  const refresh = feed.refresh;
  if (refresh?.poll) return { reason: 'refetch', cause: { name: 'poll' }, after };
  if (refresh && !refresh.overlap) return { reason: 'refetch', cause: { name: 'refetch' }, after };
  return { reason: 'consistency', cause: { name: feed.artifact.name, rule: refresh?.overlap ? 'overlap' : rule }, after };
};

/** The operation whose answer brought a nested feed's page one (its parent's). */
export const givenBy = (feed: Feed): number | undefined => {
  const original = feed.nested && optimism.unpatched(unguarded(feed.nested.source));
  return typeof original === 'object' && original !== null ? feed.pager.host.parentTag(feed.client, original) : undefined;
};

export const open = (feed: Feed, page: Page, why?: Why) => {
  // A page the parent handed over is subscribed to only once it is asked for through the pages operation.
  if (page.subscription || !feed.active || page.given) return;
  // A page without data was asked for when it was made (the first page's request is sent
  // while rendering, before its subscription opens): a `refetch(feed)` started in between
  // must not take that request's answer for its own.
  if (!page.good) page.running ??= page.opened;
  page.opened = feed.pager.clock;
  // Page one of a feed that replaced one of other variables: subscribed to for the same reason it was asked.
  if (page === feed.pages[0]) why ??= feed.replaced;
  // What the cache has of a page in parts lacks a part, with no response of it ended: the network
  // is asked (`stale`, `parts`), as `startQuery` does (Graphcache's own ask of it is dropped).
  const missing = !page.good && feed.parts && partsMissing(feed.client, page.key, feed.artifact, readCache(feed.client, feed.query, page.variables, feed.context));
  if (missing) why ??= { reason: 'stale', cause: { name: 'parts' } };
  // Asked again before the feed's effects ran (see `watch` in site.ts).
  const { early } = page;
  if (early) {
    page.early = undefined;
    page.running ??= page.opened;
    why = early;
  }
  const again = feed.failedKeys.delete(page.key) || missing || !!early;
  // Without a cache urql sends a request each time something subscribes to it: page one, which
  // the first render received (`awaitResult`), would be asked again once its request ended. It
  // is held as a query's call site holds its result, and subscribed to once asked again (`request`).
  // A request of it on its way (a `<Later>` retried before this) is shared by subscribing.
  if (!again && page === feed.pages[0] && page.good && page.running === undefined && cachelessFrom(feed.client) && requestPolicyOf(feed.client, createRequest(feed.query, page.variables), feed.context.requestPolicy) === 'cache-first') {
    const heard = (answer: OperationResult) => {
      if (feed.active && feed.pages.includes(page) && page.held) receive(feed, page, answer);
    };
    const held = feed.pager.host.held(feed.client, page.key, heard);
    page.held = true;
    page.subscription = { unsubscribe: held.stop };
    if (held.latest && held.latest !== page.good) heard(held.latest);
    return;
  }
  asking(feed, why, () => subscribe(feed, page, again ? { ...feed.context, requestPolicy: 'network-only' as const } : feed.context));
};

const subscribe = (feed: Feed, page: Page, context: Partial<OperationContext>) => {
  const request = createRequest(feed.query, page.variables);
  // A page holds its key for as long as it is subscribed, on screen while its feed is (see `holdOnScreen`).
  const holding = holdOnScreen(feed.client, { get live() { return feed.onScreen !== false; }, request });
  const asked = feed.client.executeQuery(request, context).subscribe((answer) => {
    // Another reader's cache read that missed answers nothing this page asked (see `readCache`).
    if (missedElsewhere(answer, requestPolicyOf(feed.client, request, context.requestPolicy))) return;
    // A cache that kept the data of a result with errors hands them out again (see `carried`).
    const result = carried(feed.client, answer);
    // Late results of a page that was replaced, or of a feed that is no longer on screen.
    if (!feed.active || !feed.pages.includes(page)) return;
    receive(feed, page, result);
  });
  const subscription = {
    unsubscribe() {
      holding();
      asked.unsubscribe();
    },
  };
  // A cached result arrives while subscribing; the page may be gone by now.
  if (feed.active && feed.pages.includes(page)) page.subscription = subscription;
  else subscription.unsubscribe();
};

/** Sends a page's request again; its subscription receives the result. */
export const request = (feed: Feed, page: Page, requestPolicy: RequestPolicy, why?: Why) => {
  page.running ??= feed.pager.clock;
  asking(feed, why, () => {
    if (page.held && feed.parts) {
      // Held page one (see `open`) of a feed with parts: from now on its own subscription gets
      // what it asks, parts and all (a held page hears only of the parts `awaitResult` read).
      close(page);
      page.held = false;
      if (feed.active) subscribe(feed, page, { ...feed.context, requestPolicy });
      return;
    }
    // Held page one without parts stays held: the answer reaches it as every answer to its request
    // does (`onAnswer`), and no subscription of it outlives the feed. A subscription would: a call
    // site rendered before the feed's cleanup ran (Preact, after an unmount) would read its last
    // answer as if a cache had it, and ask nothing.
    if (page.given && !page.subscription) {
      // Page one of a nested feed, asked for through the pages operation (`refetch(feed)`):
      // from now on it shows what that request gets, until the parent hands over a newer one.
      if (feed.active) subscribe(feed, page, { ...feed.context, requestPolicy });
      return;
    }
    // The subscription gets the result too; urql shares a request that is in flight. A held page
    // hears of it as it reaches the runtime (`carried` tells `onAnswer`'s listeners).
    const sent = feed.client.query(feed.query, page.variables, { ...feed.context, requestPolicy }).toPromise();
    if (page.held) void sent.then((result) => void carried(feed.client, result), () => {
      // The subscription gets the error too.
    });
  });
};

/**
 * A request for a page failed. Its failure surfaces in `feed.error`, and rejects a
 * running `refetch(feed)`: a failed page stops the chain until `loadMore()` or another
 * refetch asks for it, so the refetch could not complete otherwise. A page `loadMore()`
 * asked for again settles that call too (`deliver`), and the error shows in `feed.error`.
 */
const fail = (feed: Feed, page: Page, failure: CombinedError, result: OperationResult) => {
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
  // A `refetch(feed)` waiting on it rejects with it instead; `feed.retry()` does again what failed.
  if (!feed.refresh?.asked || page.more) feed.error = feedError(feed.artifact, feed.query, error, duringOf(result, page));
};

/** What the feed was doing when a page's request failed: the reason the request carries (see `FeedFailure`). */
const duringOf = (result: OperationResult, page: Page): FeedFailure => {
  const tag = tagOf(result.operation);
  if (!tag) return page.more ? 'page' : 'refetch';
  return tag.reason === 'refetch' && tag.cause?.name === 'poll' ? 'poll' : tag.reason;
};

const receive = (feed: Feed, page: Page, received: OperationResult) => {
  const { pager } = feed;
  // An empty answer the overlays ask again (a normalized cache lost a response that came
  // after a mutation's): the page waits for that request, as for a stale result.
  if (optimism.reasking(received)) {
    page.running ??= pager.clock;
    return;
  }
  // Under `cache-only`, what a cache has of the page in part is not in the cache.
  // A response with neither data nor errors failed: asked again only when someone asks.
  const result = emptyFailure(feed.partial ? received : answerOf(received));
  // What a cache has of the page in part is not its answer, unless the feed shows partial
  // data (see `cachePartial`): the request for the rest is on its way, as for a stale result.
  if (result.stale || (!feed.partial && cachePartial(result) && result.operation.context.requestPolicy !== 'cache-only')) {
    // Optimistic overlays let go by which request a result answers, so they see each one.
    optimism.received(feed.client, page.key, result);
    // urql hands out what a page has again, marked stale, when a request for it is
    // sent: a refetch, or the cache refreshing it after a mutation.
    page.running ??= pager.clock;
    return;
  }
  // A page asked again whose response comes in parts shows it once complete: only a page's
  // first load shows its first payload and each part as it comes. A page the first render was
  // given (see `awaitResult`) is that first load, unless it was given restored data (stale: its
  // refresh is on its way, see `restoredBySsr`), whose refresh is a page asked again.
  if (result.hasNext && page.good && !page.good.hasNext && (!page.given || !!page.good.stale)) {
    page.running ??= pager.clock;
    return;
  }
  // Whether it answers a request sent for the page, rather than handing out what the page has
  // again. Read from the cache, it answers only the opening read of a page without data: a
  // page that has some was sent for no earlier than what the cache holds (Graphcache hands
  // out the same data as a new object when the subscription opens, after a `refetch(feed)`
  // started), and the request running for it is still on its way.
  // An answer to a request sent before the client's last write as of the running refresh
  // is not the refresh's (see ledger.ts): the page waits for the request the refresh sent,
  // or, when none is on its way, it is behind the refresh and asked again.
  const refresh = feed.refresh;
  const older = !!refresh && fromNetwork(result) && !answeredSince(feed.client, result, refresh.since);
  const answers = page.running !== undefined && (!page.good || fromNetwork(result)) && !(older && page.running >= refresh!.stamp);
  let sent = answers ? page.running! : page.good ? page.sent : page.opened;
  if (older) sent = Math.min(sent, refresh!.stamp - 1);
  if (answers) page.running = undefined;
  pager.clock++;
  if (isPageOne(feed, page)) pager.host.release(feed.client, page.key);
  // The errors a page's parts brought are its rows' `<Later>`'s to show (see parts.ts), not the page's.
  const error = feed.parts ? pageError(result.error) : result.error;
  // The answer an insert waited for (see `Feed.owed`): the pages after it are older than it. Stamped
  // on the data, as `moved` stamps it, so another feed with the same pages counts it the same.
  const owing = !error && result.data != null && owedBy(feed, page, tagOf(result.operation)?.id);
  // Through a derived route: the path may lead to no entity now, or to another one.
  const astray = result.data != null && (!error || feed.partial) ? strayed(feed, page, result.data) : undefined;
  if (astray) {
    // The pages stay; the error says why until a refetch of the feed or of the parent.
    feed.strayed = true;
    fail(feed, page, astray, result);
  } else if (error && feed.partial && result.data != null) {
    // `partial`: data that came with errors is what the page shows.
    if (page.good?.data !== result.data) {
      page.good = result;
      page.given = false;
      page.sent = stamp(pager, result.data, sent);
    }
    page.failed = undefined;
  } else if (error && (answers || !page.good || result.data !== page.good.data)) {
    // A result with an error never replaces what a page has, and never adds a page,
    // whatever data comes with it: an exchange may hand the page's own data back.
    fail(feed, page, error, result);
  } else if (page.good && result.data === page.good.data) {
    // The same result again, from the cache (a partially failed first page included).
    page.failed = undefined;
    if (owing) pager.sentAt.set(result.data as object, (page.sent = Math.max(page.sent, pager.clock)));
  } else if (result.data != null) {
    // Page one as it was, for `reconcile`: a `refetch(feed)` asks for every page anyway.
    const before = page.good && isPageOne(feed, page) && hasLaterPages(feed) && !feed.refresh ? { ...page, memo: undefined, plain: undefined } : undefined;
    page.good = result;
    page.given = false;
    page.sent = stamp(pager, result.data, owing ? Math.max(sent, pager.clock) : moved(feed, before, page, sent));
    page.failed = undefined;
  }
  // Optimistic overlays let go by which request a result answers, so they see each one; once
  // the page has it, so that they stay over the list on screen while that holds it back.
  optimism.received(feed.client, page.key, result);
  settleOutside(feed);
  site(feed)?.update();
};

/**
 * Whether this data of the page is the answer an insert into it waited for (see `Feed.owed`):
 * from a request sent after the insert's result, or one no tag tells the time of. Lets the mark go.
 */
export const owedBy = (feed: Feed, page: Page, tag: number | undefined): boolean => {
  if (feed.owed?.key !== page.key || (tag !== undefined && tag <= feed.owed.tag)) return false;
  feed.owed = undefined;
  return true;
};

/**
 * When page one's new data counts as sent, for the pages after it (see `reconcile`): kept,
 * as old as before (they stay); refreshed, as new as now (they are older, and asked for
 * again). A cache update that changed its members (a normalized cache adding or removing
 * an item) refreshes them; one that answers a request with the same members keeps them.
 */
const moved = (feed: Feed, before: Page | undefined, page: Page, sent: number): number => {
  if (!before) return sent;
  let verdict: 'keep' | 'refresh';
  try {
    verdict = reconcile(feed, before, page, 'answer');
  } catch {
    // A callback that throws: the next settle throws it where it is caught.
    return sent;
  }
  return verdict === 'keep' ? Math.min(sent, before.sent) : Math.max(sent, feed.pager.clock);
};
