/**
 * What a page shows: the value the page function makes of its data (with the optimistic overlays,
 * and without them for the chain), each object once across the pages, and the list that is consistent.
 */
import * as optimism from '../views.ts';
import { guardAs } from '../guard.ts';
import { place } from '../parts-slot.ts';
import type { OperationResult } from '@urql/core';
import type { Callbacks, Feed, Nested, Page, Shown, Source } from './feed.ts';
import { aheadOf, itemKey, listAt, locateAll, lookahead, sameData, sameParam, without } from './lists.ts';
import { request, RETRY } from './requests.ts';
import { entityAt, keyText, viaFix, viaText } from './nested.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * What the page function gets for a page's data: the data handed out, or for a nested
 * feed the entity in it, which a page the parent handed over already is.
 */
const input = (feed: Feed, page: Page, data: unknown): unknown => {
  // Page one's data is the parent's, unguarded for the overlays (see `resultFor`): guarded
  // again as the parent's data at that place, patched or not.
  if (page.given) {
    const nested = feed.nested!;
    return guardAs(entityOf(feed, nested, page, data), entityOf(feed, nested, page, page.good && (nested.shown.get(page.good) ?? page.good.data)));
  }
  // The objects the parts arrive on, for `<Later>` in the rows: retrying asks the page again.
  if (feed.parts) place(feed.client, page.key, feed.artifact, data, () => request(feed, page, 'network-only', RETRY), feed.partial, page.good);
  const handed = feed.pager.host.handOut(data, feed.artifact, page.checked);
  return feed.nested ? entityOf(feed, feed.nested, page, handed) : handed;
};

/** The entity a nested feed's page is read from; in development, checked to be the one the parent handed over. */
const entityOf = (feed: Feed, nested: Nested, page: Page, data: unknown): unknown => {
  const value = entityAt(nested, data);
  // Through a derived route, each answer was checked as it came (see `strayed`): page one read
  // through the path is the entity the path leads to now, and the pages after it are its.
  if (page.given || nested.via === 'path') return value;
  const fix = viaFix(nested);
  if (value == null) {
    throw new Error(`tactiql: ${feed.artifact.name} found no ${nested.type} ${keyText(nested, nested.source)} ${viaText(nested)} for a later page ` +
      `of the list whose first page came with it, so the page cannot be read. ${fix}`);
  }
  if (process.env.NODE_ENV !== 'production' && nested.keys.length) {
    const read = (object: unknown, key: string) => (object as Record<string, unknown>)[key];
    if (nested.keys.some((key) => !Object.is(read(value, key), read(nested.source, key)))) {
      throw new Error(`tactiql: ${feed.artifact.name} read a later page from ${nested.type} ${keyText(nested, value)} ${viaText(nested)}, but the ` +
        `list's first page came with ${nested.type} ${keyText(nested, nested.source)}: its pages would be another ${nested.type}'s. ${fix}`);
    }
  }
  return value;
};

export const valueOf = (feed: Feed, page: Page, callbacks: Callbacks): unknown => {
  const good = page.good!;
  // Optimistic overlays patch the page's data; the memo holds while the same ones apply.
  const data = shownData(feed, page, good);
  if (page.memo?.good === good && page.memo.data === data && page.memo.page === callbacks.page) return page.memo.value;
  const value = callbacks.page(input(feed, page, data), page.param);
  page.memo = { good, data, page: callbacks.page, value };
  return value;
};

/**
 * The page's value without optimistic overlays, which the second callback sees: the
 * server decides which pages a feed has, an overlay only changes what they show, so
 * taking it back (a failed mutation) never leaves a page missing.
 */
export const chainOf = (feed: Feed, page: Page, callbacks: Callbacks): unknown => {
  const value = valueOf(feed, page, callbacks);
  const good = page.good!;
  if (page.memo!.data === good.data) return value;
  if (page.plain?.good === good && page.plain.page === callbacks.page) return page.plain.value;
  const plain = callbacks.page(input(feed, page, good.data), page.param);
  page.plain = { good, page: callbacks.page, value: plain };
  return plain;
};

/**
 * Whether two results of a page are the same page as far as the pages after it go: the
 * same next parameter, and the same items in the same order (by their key fields; an
 * item without them as the same data at its place). Only the fields of items changed
 * (a normalized cache patching an object, an edit the server made): the pages after it
 * are still the ones it leads to. Read without optimistic overlays, like the chain.
 */
const sameMembers = (feed: Feed, a: Page, b: Page, callbacks: Callbacks): boolean => {
  const chainA = chainOf(feed, a, callbacks);
  const chainB = chainOf(feed, b, callbacks);
  if (sameData(chainA, chainB)) return true;
  const keys = feed.artifact.keys;
  if (!keys || !sameParam(callbacks.next(chainA, a.param), callbacks.next(chainB, b.param))) return false;
  const itemsOf = (page: Page, chain: unknown) => {
    const paths = locateAll(page.good!.data, chain, feed.artifact.lists);
    return paths.length ? paths.flatMap((path) => listAt(page.good!.data, path) ?? []) : undefined;
  };
  const itemsA = itemsOf(a, chainA);
  const itemsB = itemsOf(b, chainB);
  if (!itemsA || !itemsB || itemsA.length !== itemsB.length) return false;
  return itemsA.every((item, index) => {
    const key = itemKey(keys, item);
    return key !== undefined ? key === itemKey(keys, itemsB[index]) : sameData(item, itemsB[index]);
  });
};

/**
 * Page one has new data, from where (see `reconcile`): `answer`, a result for its own
 * query key (its request, or the cache updating it); `handed`, a new object the parent
 * handed over in a render that committed; `render`, the parent's object in a render that
 * has not committed yet (what that render shows, see `handedOver`).
 */
type Origin = 'answer' | 'handed' | 'render';

/**
 * What happens to the pages after page one when page one has new data: `keep`, they are
 * still the ones it leads to (the same members, see `sameMembers`: only fields of its
 * items changed); `refresh`, they are older than it and asked for again, while the list
 * on screen stays until they are in. The one place that decides it, for every origin;
 * each caller applies the verdict to what it holds (a stamp, the feed, a render's list).
 * A page one handed over while its own request runs is not compared: that answer decides.
 */
export const reconcile = (feed: Feed, pageOne: Page, next: Page, origin: Origin, callbacks: Callbacks = feed.callbacks): 'keep' | 'refresh' => {
  if (origin !== 'answer' && pageOne.running !== undefined) return 'refresh';
  return sameMembers(feed, pageOne, next, callbacks) ? 'keep' : 'refresh';
};

/** Page one: the page nearest the feed's start, which a nested feed's parent hands over. */
export const isPageOne = (feed: Feed, page: Page): boolean => page === feed.pages[0];
/** Whether the feed has pages after page one, which a change of page one may make older. */
export const hasLaterPages = (feed: Feed): boolean => feed.pages.length > 1;

/** What `valueOf` made the page's value of, right after it did. */
export const sourceOf = (page: Page): Source => ({ page, good: page.good!, data: page.memo!.data, raw: page.memo!.value });

/**
 * The values of a list of pages with each object shown once, at its first place: an
 * object a page before shows (or the same page, earlier) is left out of the list a page
 * reads, by the key fields of its type (`artifact.keys`; an edge by its node's). Objects
 * of types without key fields are shown as the server sent them.
 */
const distinct = (feed: Feed, callbacks: Callbacks, sources: readonly Source[]): unknown[] => {
  const keys = feed.artifact.keys;
  const values = sources.map((source) => source.raw);
  if (!keys) return values;
  // Each list of the pages (by its place in the data) shows an object once.
  const seenIn = new Map<string, Set<string>>();
  sources.forEach(({ page, good, data, raw }, index) => {
    const drops: [readonly string[], number[]][] = [];
    for (const path of locateAll(data, raw, feed.artifact.lists)) {
      const items = listAt(data, path)!;
      let seen = seenIn.get(path.join('.'));
      if (!seen) seenIn.set(path.join('.'), (seen = new Set()));
      const drop: number[] = [];
      // The items the next page was asked for again (one more than shown) stay where both
      // have them. Which those are is the server's list's to say: an item an overlay
      // inserted or removed does not change how many the page was asked for.
      const server = listAt(good.data, path) ?? items;
      const count = lookahead(page.param, sources[index + 1]?.page.param, server.length);
      const ahead = new Set(aheadOf(server, count, feed.backward).map((item) => itemKey(keys, item)));
      items.forEach((item, at) => {
        const key = itemKey(keys, item);
        if (key === undefined) return;
        if (seen.has(key)) drop.push(at);
        else if (!count || !ahead.has(key)) seen.add(key);
      });
      if (drop.length) drops.push([path, drop]);
    }
    // Page one handed over by the parent is its parent's data: nothing before it.
    if (drops.length && !page.given) values[index] = distinctValue(feed, page, callbacks, data, drops);
  });
  return values;
};

/** The page's value made of its data without the items at `drop` of its list; the same while they are the same. */
const distinctValue = (feed: Feed, page: Page, callbacks: Callbacks, data: unknown, drops: readonly (readonly [readonly string[], readonly number[]])[]): unknown => {
  const removed = drops.map(([path, drop]) => `${path.join('.')}:${drop.join(',')}`).join(';');
  const memo = page.distinct;
  if (memo && memo.data === data && memo.removed === removed && memo.page === callbacks.page) return memo.value;
  const kept = drops.reduce<unknown>((current, [path, drop]) => without(current, path, new Set(drop)), data);
  const value = callbacks.page(input(feed, page, kept), page.param);
  page.distinct = { data, removed, page: callbacks.page, value };
  return value;
};

/**
 * Whether the server's pages show an object twice: pages that overlap are of different
 * lists (the list changed between their requests). Only once every loaded page is in.
 */
export const overlapping = (feed: Feed): boolean => {
  const keys = feed.artifact.keys;
  if (!keys) return false;
  const seenIn = new Map<string, Set<string>>();
  for (const [index, page] of feed.pages.entries()) {
    if (!page.good) return false;
    const data = page.good.data;
    for (const path of locateAll(data, chainOf(feed, page, feed.callbacks), feed.artifact.lists)) {
      const items = listAt(data, path)!;
      let seen = seenIn.get(path.join('.'));
      if (!seen) seenIn.set(path.join('.'), (seen = new Set()));
      const own = new Set<string>();
      // The items the next page was asked for again (one more than shown) are not an overlap.
      const count = lookahead(page.param, feed.pages[index + 1]?.param, items.length);
      const ahead = new Set(aheadOf(items, count, feed.backward));
      for (const item of items) {
        const key = itemKey(keys, item);
        if (key === undefined) continue;
        if (seen.has(key)) return true;
        if (!ahead.has(item)) own.add(key);
      }
      for (const key of own) seen.add(key);
    }
  }
  return false;
};

/**
 * In development: a later page that came back holding every item of the first one, in
 * order, at its start (at its end for a `{ previous }` feed, whose later pages come before
 * page one in the list), is a page answered with more items than its own request could
 * return: a cache resolver that merges pages (Graphcache's `relayPagination()`) answers
 * each page's query with every page so far. Said once per feed.
 */
export const warnMergedPages = (feed: Feed) => {
  if (feed.warnedMerged) return;
  const keys = feed.artifact.keys!;
  const itemsOf = (page: Page) => {
    const data = page.good!.data;
    // The first list of the page: pages merged by a resolver are merged in each of its lists alike.
    const path = locateAll(data, chainOf(feed, page, feed.callbacks), feed.artifact.lists)[0];
    return (path ? listAt(data, path) ?? [] : []).map((item) => itemKey(keys, item));
  };
  const first = itemsOf(feed.pages[0]!);
  if (!first.length || first.includes(undefined)) return;
  const merged = feed.pages.slice(1).findIndex((page) => {
    const items = itemsOf(page);
    const offset = feed.backward ? items.length - first.length : 0;
    return items.length > first.length && first.every((key, index) => items[offset + index] === key);
  });
  if (merged < 0) return;
  feed.warnedMerged = true;
  console.warn(
    `tactiql: page ${merged + 2} of ${feed.artifact.name} came back with every item of page 1 at its ${feed.backward ? 'end' : 'start'}: more items than its own ` +
      'request could return. A cache resolver that merges pages (Graphcache\'s relayPagination()) answers each page with every ' +
      'page so far, and startPages() chains pages by their own cursors: remove that resolver from the field the feed reads.',
  );
};

/**
 * The list on screen, while the chain is not consistent, with the optimistic overlays
 * as they are now: the same results, so the same pages and `hasMore`, but a value
 * whose overlays changed is made again from its result. The same list when none did.
 */
export const repatched = (feed: Feed, shown: Shown, callbacks: Callbacks): Shown => {
  let sources: Source[] | undefined;
  shown.sources.forEach((source, index) => {
    const { page, good } = source;
    const data = shownData(feed, page, good);
    if (data === source.data) return;
    sources ??= [...shown.sources];
    const raw = page.good === good && page.memo?.good === good && page.memo.data === data && page.memo.page === callbacks.page
      ? page.memo.value
      : callbacks.page(input(feed, page, data), page.param);
    sources[index] = { page, good, data, raw };
  });
  return sources ? listOf(feed, callbacks, sources, shown.hasMore) : shown;
};

/**
 * The list as the server rendered it: each page's result without the overlays over it. What a render that hydrates the
 * server's HTML hands out (see `startPages`); the same list when no overlay changes it.
 */
export const asServer = (feed: Feed, shown: Shown, callbacks: Callbacks): Shown => {
  if (shown.sources.every((source) => source.data === source.good.data)) return shown;
  const sources = shown.sources.map((source) =>
    source.data === source.good.data ? source : { ...source, data: source.good.data, raw: callbacks.page(input(feed, source.page, source.good.data), source.page.param) });
  return listOf(feed, callbacks, sources, shown.hasMore);
};

/** A list handed out, made of these sources: each object once (see `distinct`). */
export const listOf = (feed: Feed, callbacks: Callbacks, sources: Source[], hasMore: boolean): Shown =>
  ({ values: distinct(feed, callbacks, sources), hasMore, sources });

/**
 * The list as it is now, when it is consistent with these callbacks: every page in,
 * none being refreshed or failed, none older than the page before it, and each
 * page's parameter derived from the one before. A page that says there are no more
 * ends the list there.
 */
export const consistent = (feed: Feed, callbacks: Callbacks, first?: Page): Shown | undefined => {
  const sources: Source[] = [];
  // A nested feed's page one as a render would have it (see `handedOver`).
  const pages = first ? [first, ...feed.pages.slice(1)] : feed.pages;
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index]!;
    if (!page.good || page.running !== undefined || page.failed) return undefined;
    const before = pages[index - 1];
    if (before && page.sent < before.sent) return undefined;
    valueOf(feed, page, callbacks);
    sources.push(sourceOf(page));
    const param = callbacks.next(chainOf(feed, page, callbacks), page.param);
    const following = pages[index + 1];
    if (param == null) return listOf(feed, callbacks, sources, false);
    if (!following) return listOf(feed, callbacks, sources, true);
    if (!sameParam(param, following.param)) return undefined;
  }
  return undefined;
};

/**
 * The list a feed shows now, as the one before it when that has the same values. A page answered again can bring the value it
 * had (see same-objects.ts): the array stays, and the results it is of are the new ones, which mutations wait to see shown.
 */
const sameList = (before: Shown | undefined, now: Shown): Shown => {
  const same = before && before.hasMore === now.hasMore && before.values.length === now.values.length && before.values.every((value, index) => value === now.values[index]);
  if (!same) return now;
  return before.sources.length === now.sources.length && before.sources.every((source, index) => source.good === now.sources[index]!.good && source.data === now.sources[index]!.data) ? before : { ...now, values: before.values };
};

/**
 * The list to show with these callbacks once the first page is in: the consistent one (the
 * one shown before when it has the same values); while the chain is not consistent, the one
 * shown before with the overlays as they are now.
 */
export const shownNow = (feed: Feed, callbacks: Callbacks, before: Shown | undefined): Shown => {
  const now = consistent(feed, callbacks);
  if (now) return sameList(before, now);
  if (before) return repatched(feed, before, callbacks);
  // The first page is in, so the feed has been consistent at least with that page alone.
  const first = feed.pages[0]!;
  valueOf(feed, first, callbacks);
  return listOf(feed, callbacks, [sourceOf(first)], callbacks.next(chainOf(feed, first, callbacks), first.param) != null);
};

/**
 * The data a page shows: its result with the overlays that apply to its query key; page
 * one handed over by the parent, as the parent shows it (the parent applied them).
 */
export const shownData = (feed: Feed, page: Page, good: OperationResult): unknown =>
  page.given && feed.nested
    ? (feed.nested.shown.get(good) ?? good.data)
    : optimism.patch(feed.client, page.key, good.data, feed.artifact.nullable);
