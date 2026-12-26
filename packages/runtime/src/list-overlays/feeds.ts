/**
 * Inserts into a feed: the page and the list of the page an insert shows in, the page of another
 * feed that is the same list, and what the feeds showing the list owe once a call inserted into it.
 */
import { type FeedOrigin, type FeedTarget, type Inserted, isObject, keyOf, type Overlay, type Scoped, type Store, storeOf, update } from '../optimistic.ts';
import { type FeedInfo, feedOf, feedsShowing, type GivenPage } from '../views.ts';
import type { Client } from '@urql/core';
import { fieldsOf, itemsOf, valuesOf } from './read-lists.ts';
import { eventRule, promisedRule } from './events.ts';

/**
 * The page of a feed an insert shows in, by its key: the first page, or with `at: 'end'`
 * the last one once every page of its list is loaded (while there are more, the end is not
 * on screen). Looked up when the overlay applies, so the item appears when the last page loads.
 */
export function pageOf(inserted: Inserted): number | undefined {
  const feed = destinationOf(inserted.client, inserted.feed, inserted.origin);
  if (!feed) return inserted.at === nearEnd(!!inserted.origin?.backward) ? inserted.origin?.first : undefined;
  return insertPage(feed, inserted.at);
}

/** The end of a feed's list its page one holds: the start, or for a `{ previous }` feed (a chat opened at its newest message) the end. */
const nearEnd = (backward: boolean): 'start' | 'end' => (backward ? 'end' : 'start');

/**
 * The page an insert at `at` shows in, by its key: page one at the end of the list it holds
 * (at once: that end is loaded by definition), the last page loaded at the other end once
 * nothing is left to load there (`hasMore`, or a `{ previous }` feed's `hasPrevious`, false).
 * Where in the page it goes is `at`'s: its start or its end.
 */
export function insertPage(feed: Pick<FeedInfo, 'keys' | 'hasMore' | 'backward'>, at: 'start' | 'end'): number | undefined {
  if (at === nearEnd(!!feed.backward)) return feed.keys[0];
  return feed.hasMore ? undefined : feed.keys.at(-1);
}

/**
 * The feed an insert names as its call site shows it now, when that is still the list it
 * showed when the mutation was called (the same first page); undefined once it shows another.
 */
function feedNow(inserted: Inserted): FeedInfo | undefined {
  const feed = feedOf(inserted.feed);
  return feed && (!inserted.origin || feed.keys[0] === inserted.origin.first) ? feed : undefined;
}

/**
 * The list a mutation was called for, as a feed shows it now: the feed it named while that
 * still shows the list, else another mounted feed that does (another reader of the same
 * arguments), the one with the most pages loaded. Undefined when none shows it.
 */
function destinationOf(client: Client, feed: unknown, origin: FeedOrigin | undefined): FeedInfo | undefined {
  const named = feedOf(feed);
  if (named && (!origin || named.keys[0] === origin.first)) return named;
  if (!origin) return undefined;
  let best: FeedInfo | undefined;
  for (const other of feedsShowing(client, origin.first)) if (!best || other.keys.length > best.keys.length) best = other;
  return best;
}

/** The list a feed shows, as an insert's destination: decided when the mutation is called. */
export function originOf(feed: FeedInfo): FeedOrigin {
  return { first: feed.keys[0]!, backward: !!feed.backward, within: feed.within, list: feed.list, given: feed.given && givenTarget(feed.given) };
}

/** Page one handed over by a parent with key fields (or the root): its object as an entity key. */
function givenTarget(given: GivenPage): FeedOrigin['given'] {
  if (given.place) return { place: given.place, key: given.key, except: given.except };
  const owner = given.owner;
  const parent = given.parent === null ? null : owner && keyOf(given.parent, { [owner.typename]: { keys: owner.keys, fields: [] } }, owner.typename)?.key;
  return parent === undefined ? undefined : { parent, key: given.key, except: given.except };
}

/**
 * The list an insert into a feed goes to for a page of it. Page one of a nested feed is
 * its parent's data: the item goes into the list of the parent's object, where the
 * parent's query shows it, and not into the feed's own later pages (`except`).
 */
export function feedTargetOf(inserted: Inserted, page: number | undefined): FeedTarget | undefined {
  if (page === undefined) return undefined;
  const feed = feedNow(inserted);
  // The call site shows another list now: the item stays where it was put, at the start of
  // the list the feed showed then (its parent's object, or its first page wherever it shows).
  const origin = feed ? originOf(feed) : inserted.origin;
  if (!origin) return undefined;
  if (origin.given && page === origin.first) return origin.given;
  return { page, within: origin.within, list: origin.list };
}

/**
 * Every list of a feed a `remove: { from: feed }` hides its object from: the pages of the
 * list the feed showed when the mutation was called (the pages it has loaded since, while it
 * still shows that list), page one of a nested feed in its parent's object.
 */
export function scopedTargetsOf(client: Client, scoped: Scoped): FeedTarget[] {
  const { origin } = scoped;
  if (!origin) return [];
  const feed = destinationOf(client, scoped.feed, origin);
  const pages = feed ? feed.keys : scoped.pages ?? [];
  const out: FeedTarget[] = pages.map((page) => (origin.given && page === origin.first ? origin.given : { page, within: origin.within, list: origin.list }));
  // Another feed whose page one is the same list: the object leaves its pages too.
  if (!origin.given && !origin.within) {
    const store = storeOf(client);
    const mine = pageListOf(store, origin.first, origin.list);
    for (const other of mine ? otherFeeds(store, origin.first) : []) {
      const theirs = pageListOf(store, other.keys[0]!, other.list);
      if (theirs?.id === mine!.id) for (const page of other.keys) out.push({ page, within: undefined, list: other.list });
    }
  }
  return out;
}

/** The root feeds on screen other than the one whose page one is `first`. */
function otherFeeds(store: Store, first: number): FeedInfo[] {
  const out = new Set<FeedInfo>();
  for (const view of store.views) for (const [key] of view.shown()) if (key !== first) for (const feed of feedsShowing(store.client, key)) if (!feed.given && !feed.within) out.add(feed);
  return [...out];
}

/**
 * Page one of another feed that is the same list as the page an insert at its feed's near end goes into: the same
 * root field read with the same argument values (a feed whose tag is a prop beside one with the literal). The item
 * shows there too, at the same end. Undefined for any other key.
 */
export function mirrorPage(inserted: Inserted, target: FeedTarget, key: number): FeedTarget | undefined {
  const backward = !!inserted.origin?.backward;
  if (!('page' in target) || target.page === key || target.within || inserted.at !== nearEnd(backward)) return undefined;
  const other = feedsShowing(inserted.client, key).find((feed) => !feed.given && !feed.within && !!feed.backward === backward);
  if (!other) return undefined;
  const store = storeOf(inserted.client);
  const mine = pageListOf(store, target.page, target.list);
  const theirs = mine && pageListOf(store, key, other.list);
  return theirs && theirs.id === mine!.id ? { page: key, within: undefined, list: theirs.name } : undefined;
}

/** The response keys of an object's lists (a connection is one): `list` alone where it is given. */
export const listNamesIn = (object: Record<string, unknown>, list: string | undefined): string[] =>
  list !== undefined ? [list].filter((name) => name in object) : Object.entries(object).flatMap(([name, value]) => (Array.isArray(value) || (isObject(value) && (Array.isArray(value.edges) || Array.isArray(value.nodes))) ? [name] : []));

/** A root feed's page: the response key of its list, its field, and the list as the server knows it (its field and argument values). */
export function pageListOf(store: Store, key: number, list: string | undefined): { name: string; field: string; id: string } | undefined {
  let data: unknown;
  for (const view of store.views) for (const [shown, value] of view.shown()) if (shown === key) data = value;
  if (!isObject(data)) return undefined;
  const names = listNamesIn(data, list);
  if (names.length !== 1) return undefined;
  const asked = store.variables.get(key);
  const field = asked?.document && fieldsOf(asked.document).get(names[0]!)?.[0];
  return field ? { name: names[0]!, field: field.name.value, id: `${field.name.value} ${valuesOf(field, asked!.variables, undefined)}` } : undefined;
}

/**
 * The page an insert into a feed refetches: the one it shows in, or the first while the
 * end is not loaded (the feed starts over from there).
 */
export function refetchedPageOf(inserted: Inserted): number | undefined {
  return pageOf(inserted) ?? inserted.origin?.first;
}

/**
 * Whether the key is a page of a feed after the one an insert of the overlay has asked again
 * (a nested feed's page one through its parent's query). An item more in a page moves where it
 * ends, so the parameter of each page after it is known once that page is in: the feed asks
 * them then, one by one (`settle` in pages.ts), and a request with the old parameter would be
 * for a page nothing shows. The feed asks them whatever that page brings (see `owe`).
 */
export function follows(overlay: Overlay, key: number): boolean {
  return overlay.inserts.some((inserted) => {
    if (inserted.quiet || inserted.feed === undefined) return false;
    const feed = destinationOf(inserted.client, inserted.feed, inserted.origin);
    const page = feed && refetchedPageOf(inserted);
    if (page === undefined) return false;
    const at = feed!.keys.indexOf(page);
    return at >= 0 && feed!.keys.indexOf(key) > at;
  });
}

/**
 * Whether the key is a page of a forward feed before the loaded last page an insert of the
 * overlay put its row at the end of: an item at the end moves none of their boundaries, so
 * they are not asked for it (as an append to a `{ previous }` feed asks none of its pages);
 * what else the result changed on them, it patches.
 */
export function precedes(overlay: Overlay, key: number): boolean {
  return overlay.inserts.some((inserted) => {
    if (inserted.quiet || inserted.feed === undefined || inserted.at !== 'end' || inserted.origin?.backward) return false;
    const page = pageOf(inserted);
    const feed = page === undefined ? undefined : destinationOf(inserted.client, inserted.feed, inserted.origin);
    const index = feed ? feed.keys.indexOf(key) : -1;
    return index >= 0 && index < feed!.keys.indexOf(page!);
  });
}

/**
 * A successful insert into a feed tells each feed showing its list that the pages after the
 * one it asks again (see `follows`) are owed a request after that page's next answer to a
 * request sent after the call (`called`): one with the same members (the server put the row
 * elsewhere) would leave them as they were.
 */
export function owe(overlay: Overlay): void {
  for (const inserted of overlay.inserts) {
    const page = inserted.quiet || inserted.feed === undefined ? undefined : refetchedPageOf(inserted);
    if (page === undefined) continue;
    const named = feedOf(inserted.feed);
    for (const feed of new Set([...(named ? [named] : []), ...feedsShowing(inserted.client, inserted.origin?.first ?? page)])) {
      if (feed.keys.indexOf(page) >= 0 && feed.keys.indexOf(page) < feed.keys.length - 1) feed.owe?.(page, inserted.called ?? 0);
    }
  }
}

/** A feed page's lists: each list or connection in its data, as its items. */
export function feedListsIn(data: unknown): (readonly unknown[])[] {
  const found: (readonly unknown[])[] = [];
  const search = (value: unknown): void => {
    if (Array.isArray(value)) {
      found.push(value);
      return value.forEach(search);
    }
    if (!isObject(value)) return;
    const items = Array.isArray(value.edges) || Array.isArray(value.nodes) ? itemsOf(value) : undefined;
    if (items) found.push(items);
    Object.values(value).forEach(search);
  };
  search(data);
  return found;
}

/**
 * A feed shows a page it did not show when the overlays last changed (it loaded one, or
 * started over): the page an insert into it shows in may be another now (the last page
 * came in), which is known once the feed shows its new pages. Checked after the current
 * task; the views render again if it moved.
 */
export function feedsMoved(store: Store, key: number): void {
  if (store.movingFeeds) return;
  const feeds = store.overlays.flatMap((overlay) => overlay.inserts).filter((inserted) => inserted.feed !== undefined);
  if (!feeds.length || feeds.every((inserted) => destinationOf(inserted.client, inserted.feed, inserted.origin)?.keys.includes(key))) return;
  store.movingFeeds = true;
  setTimeout(() => {
    store.movingFeeds = false;
    let moved = false;
    for (const inserted of store.overlays.flatMap((overlay) => overlay.inserts)) {
      if (inserted.feed === undefined) continue;
      const page = pageOf(inserted);
      if (page !== inserted.page) moved = true;
      inserted.page = page;
    }
    if (moved) update(store);
  }, 0);
}

/** The request log's words for a page of a `{ previous }` feed an item was appended to (see `Inserted.quiet`). */
const APPENDED = "appended at the end of a { previous } feed";

/** Whether the key is a page of a feed a quiet insert of the overlay went into (see `Inserted.quiet`). */
export function appendedTo(overlay: Overlay, key: number): boolean {
  return quietRule(overlay, key) !== undefined;
}

/** The request log's words for a page of a feed a quiet insert went into (see `Inserted.quiet`), or undefined. */
export function quietRule(overlay: Overlay, key: number): string | undefined {
  const inserted = overlay.inserts.find((each) => each.quiet && !!destinationOf(each.client, each.feed, each.origin)?.keys.includes(key));
  if (!inserted) return undefined;
  return inserted.event ? eventRule(inserted.at) : inserted.promised ? promisedRule(inserted.at) : APPENDED;
}
