/**
 * A feed whose first page comes with its parent's data: where its list sits in the parent's object,
 * page one as the parent hands it over, and the route a feed read again by its path takes.
 */
import * as optimism from '../views.ts';
import { unguarded } from '../guard.ts';
import { CombinedError, type DocumentInput, type OperationResult } from '@urql/core';
import type { OperationArtifact, QueryErrorEntry } from '../index.ts';
import { noteOf, type RouteNote } from '../routes.ts';
import { alwaysNew } from '../same-objects.ts';
import { type Callbacks, type Feed, type Nested, NO_ERROR, type Page, type Pager, type Shown } from './feed.ts';
import { locateAll } from './lists.ts';
import { chainOf, consistent, hasLaterPages, isPageOne, listOf, reconcile, repatched, sourceOf, valueOf } from './values.ts';
import { close, givenBy, owedBy } from './requests.ts';
import { settleOutside, site } from './settle.ts';

/** The entity's key values, for messages: `{"id":"1"}`. */
export const keyText = (nested: Nested, entity: unknown): string =>
  nested.keys.length && typeof entity === 'object' && entity !== null
    ? JSON.stringify(Object.fromEntries(nested.keys.map((key) => [key, (unguarded(entity) as Record<string, unknown>)[key]])))
    : '';

export const viaText = (nested: Nested): string =>
  nested.via === 'node' ? 'through node(id:)' : nested.via === 'refetchFrom' ? 'through its refetchFrom'
    : nested.via === 'path' ? `through the path ${nested.note?.parent ?? 'its parent\'s query'} took to it` : `through Query.${nested.via.slice('config:'.length)}`;

export const viaFix = (nested: Nested): string =>
  nested.via === 'path'
    ? `The path now leads elsewhere (another ${nested.type}, or none): refetch(feed) or a refetch of ${nested.note?.parent ?? 'the parent\'s query'} reads the list again from page one.`
    : nested.via === 'refetchFrom'
    ? `Make refetchFrom lead to the ${nested.type} the list belongs to: the one startPages() is given.`
    : nested.via === 'node'
      ? `The server's node(id:) must return the ${nested.type} with the id it is given.`
      : `The config's refetch: { ${nested.type}: '${nested.via.slice('config:'.length)}' } must name a field that returns the ${nested.type} its arguments identify.`;

/** Page one of a nested feed, when the parent handed it over: where an item inserted at its start goes. */
export const givenPage = (feed: Feed, list: string): optimism.GivenPage | undefined => {
  const nested = feed.nested!;
  const first = feed.shown?.sources[0]?.page;
  if (!first?.given || !first.good) return undefined;
  // The feed's own later pages read the same object again: the item is not theirs.
  const except = (key: number) => feed.pages.some((page) => !page.given && page.key === key);
  if (nested.via === 'root') return { parent: null, key: list, except };
  const entity = entityAt(nested, first.good.data);
  if (typeof entity !== 'object' || entity === null) return undefined;
  // Without key fields the parent's object is known only by where the parent's query has it:
  // for a derived route, where its result noted it (see routes.ts); otherwise, found where a view shows it.
  if (!nested.keys.length) {
    let place = nested.note ? { key: nested.note.key, path: nested.note.route.path } : feed.pager.places.get(entity);
    if (!place) {
      place = optimism.placeOf(feed.client, entity);
      if (place) feed.pager.places.set(entity, place);
    }
    return place && { parent: entity, key: list, place, except };
  }
  const typename = (entity as Record<string, unknown>).__typename;
  return { parent: entity, key: list, owner: { typename: typeof typename === 'string' ? typename : nested.type, keys: nested.keys }, except };
};

/**
 * The response key of a nested feed's list in its entity (`todoPages_6ff4bf27`): page one
 * is the parent's object, which may hold other lists. Undefined when the page function
 * returns something other than one field of the entity.
 */
export const listKey = (feed: Feed): string | undefined => {
  const first = feed.shown?.sources[0];
  if (!first) return undefined;
  const entity = entityAt(feed.nested!, first.good.data, true);
  if (typeof entity !== 'object' || entity === null) return undefined;
  return listField(feed, entity, first.page.param);
};

/**
 * Where a nested feed's list sits in its parent's data: the entity at the path of the pages
 * operation (`nested.path`) in a page's data (page one's is the parent's object wrapped
 * under that path, see `wrap`), and in that entity the field the page function reads (see
 * `listField`). The one place that walks the path; `raw` reads past the development guard.
 */
export const entityAt = (nested: Nested, data: unknown, raw = false): unknown => {
  let entity = raw ? unguarded(data) : data;
  for (const key of nested.path) {
    entity = typeof entity === 'object' && entity !== null ? (entity as Record<string, unknown>)[key] : undefined;
    if (raw) entity = unguarded(entity);
  }
  return entity;
};

/**
 * The field of a nested feed's entity that holds the list its page function returns, or
 * holds (`{ list: issue.comments }`): the first response key of the lists it locates there.
 */
const listField = (feed: Feed, entity: object, param: unknown): string | undefined => {
  const value = feed.callbacks.page(entity, param);
  const fields = new Set(locateAll(entity, value).map((path) => path[0]!));
  if (fields.size === 1) return [...fields][0];
  // A field that is not a list (one object, a scalar): the one the value is.
  const raw = unguarded(value);
  return Object.keys(entity).find((key) => unguarded((entity as Record<string, unknown>)[key]) === raw);
};

/**
 * A page's answer through a derived route (`via: 'path'`) that does not lead to page one's
 * entity: no entity at the path now (a nullable step came back null), or, for a later page,
 * one whose key fields differ from page one's (`viewer.currentProject` is another project
 * now). Checked in production too: nothing else tells a moved relation from the same one.
 * Page one read through the path (`refetch(feed)`) is the entity the path leads to now. An
 * entity without key fields cannot be told apart: a new page-one object restarts the pages
 * after it, as for any feed.
 */
export const strayed = (feed: Feed, page: Page, data: unknown): CombinedError | undefined => {
  const nested = feed.nested;
  if (nested?.via !== 'path') return undefined;
  const entity = entityAt(nested, data, true);
  const parent = nested.note?.parent ?? "the parent's query";
  const fix = `The pages it has stay; refetch(feed) or a refetch of ${parent} reads the list again from page one.`;
  if (typeof entity !== 'object' || entity === null) {
    return new CombinedError({ networkError: new Error(
      `tactiql: ${feed.artifact.name} asked for a later page through the path ${parent} took to its ${nested.type}, and that path leads ` +
        `to no ${nested.type} now. ${fix}`) });
  }
  const first = feed.pages[0]!;
  const source = isPageOne(feed, page) || !first.good ? undefined : (entityAt(nested, first.good.data, true) as Record<string, unknown> | null);
  const read = (object: unknown, key: string) => (object as Record<string, unknown>)[key];
  if (nested.keys.length && source && nested.keys.some((key) => !Object.is(read(entity, key), read(source, key)))) {
    return new CombinedError({ networkError: new Error(
      `tactiql: ${feed.artifact.name} asked for a later page through the path ${parent} took to its ${nested.type}, and that path leads ` +
        `to ${nested.type} ${keyText(nested, entity)} now, not to ${keyText(nested, source)}, whose list's first page it has: its pages would ` +
        `be another ${nested.type}'s. ${fix}`) });
  }
  return undefined;
};

/**
 * Page one of a nested feed, as the parent hands it over: its data under the path of
 * the pages operation (`{ node: issue }`), so that it is read, patched by optimistic
 * values and inserted into like the pages that operation brings. One per object.
 */
export const resultFor = (feed: Feed, nested: Nested, source: unknown): OperationResult => {
  // The parent hands over its data with its overlays applied (and, in development,
  // guarded): the result is the response data under them, and what the parent shows is
  // kept next to it. The overlays of page one are the parent's query's.
  const shown = unguarded(source);
  const original = optimism.unpatched(shown);
  // A new object of the parent's is a new answer for page one (see `adopt`).
  alwaysNew(original);
  let result = typeof original === 'object' && original !== null ? nested.results.get(original) : undefined;
  if (!result) {
    // The errors of the parent's result inside the list are page one's.
    const failed = givenFailure(feed, original);
    result = { data: wrap(nested, original), error: failed?.error, stale: false, hasNext: false } as unknown as OperationResult;
    if (failed) givenErrors.set(result, failed.entries);
    if (typeof original === 'object' && original !== null) nested.results.set(original, result);
  }
  nested.shown.set(result, wrap(nested, shown));
  return result;
};

/** Page one's errors as the parent's query reports them (by its field names), by result. */
export const givenErrors = new WeakMap<OperationResult, readonly QueryErrorEntry[]>();

/** The errors of the parent's result inside the list page one is, of the object page one comes with. */
const givenFailure = (feed: Feed, entity: unknown) => {
  if (typeof entity !== 'object' || entity === null) return undefined;
  const list = listField(feed, entity, feed.callbacks.variables(undefined)[1]);
  return list === undefined ? undefined : feed.pager.host.parentErrors(feed.client, entity, list);
};

/** The parent's object under the path of the pages operation, the same object for the same one. */
const wrap = (nested: Nested, entity: unknown): unknown => {
  if (!nested.path.length) return entity;
  const known = typeof entity === 'object' && entity !== null ? nested.wrapped.get(entity) : undefined;
  if (known) return known;
  let data: unknown = entity;
  for (const key of [...nested.path].reverse()) data = { [key]: data };
  if (typeof entity === 'object' && entity !== null) nested.wrapped.set(entity, data);
  return data;
};

/**
 * The parent handed over a new object for page one (a commit renders it): page one
 * refreshed now. The pages after it are asked again (their parameters computed anew)
 * and the list on screen stays until they are in. When it has the same members (only
 * fields of its items changed, see `sameMembers`), nothing moved: the page takes the new
 * object and the chain stays.
 */
export const adopt = (feed: Feed, source: unknown) => {
  const nested = feed.nested;
  if (!nested || nested.source === source) return;
  nested.source = source;
  if (feed.strayed) {
    // The parent read its entity again: the pages its route failed to reach are asked again.
    feed.strayed = false;
    feed.error = NO_ERROR;
    for (const later of feed.pages) {
      if (!later.failed) continue;
      later.failed = undefined;
      later.sent = -1;
    }
  }
  const page = feed.pages[0]!;
  const fresh = resultFor(feed, nested, source);
  // The same response data with the parent's overlays as they are now: the render showed it.
  if (page.given && page.good === fresh) return;
  const view = viewOf(feed, page, fresh);
  const verdict = owedBy(feed, page, givenBy(feed)) ? 'refresh' : reconcile(feed, page, view, 'handed');
  close(page);
  if (verdict === 'keep') {
    // The same members in another object (a normalized cache hands the parent what
    // `refetch(feed)` brought for page one, or patched an item's field; a parent refetch
    // that brought the same items): the chain stays as it is.
    page.given = true;
    page.good = fresh;
    page.memo = view.memo;
    page.plain = view.plain;
    settleOutside(feed);
    site(feed)?.update();
    return;
  }
  page.given = true;
  page.good = fresh;
  page.memo = view.memo;
  page.plain = view.plain;
  page.sent = ++feed.pager.clock;
  page.running = undefined;
  page.failed = undefined;
  settleOutside(feed);
};

/** Page one as it would be with another result, for a render before the feed adopts it. */
const views = new WeakMap<OperationResult, Page>();
const viewOf = (_feed: Feed, page: Page, good: OperationResult): Page => {
  let view = views.get(good);
  if (!view || view.key !== page.key) views.set(good, (view = { ...page, given: true, good, memo: undefined, plain: undefined, subscription: undefined, more: undefined }));
  view.param = page.param;
  return view;
};

/**
 * The route a parent's result noted on the object a feed read again by its path starts
 * from (see routes.ts), or why there is none: the object did not come from a result of a
 * query that selects page one (data made in code, `mock()`, a copy, a server component's
 * props), and the feed cannot read later pages. Never a search for another way.
 */
export const routeOf = (artifact: OperationArtifact, value: unknown): { note: RouteNote } | { lost: CombinedError } => {
  const original = optimism.unpatched(unguarded(value));
  const note = noteOf(original, artifact.name);
  if (note) return { note };
  const type = artifact.feed!.type;
  return {
    lost: new CombinedError({
      networkError: new Error(
        `tactiql: ${artifact.name} cannot read later pages: they read the ${type} again by the path the parent's query took to it, and ` +
          `the ${type} it was given was not handed out by a query that selects its first page (data made in code or with mock(), ` +
          `a copy such as { ...object }, or a server component's props), so there is no path to take. Pass the object a query ` +
          `handed out, or give the call a way to read the ${type} by its key: refetchFrom, or refetch in tactiql.config.ts.`,
      ),
    }),
  };
};

export const lostDocument = (pager: Pager, artifact: OperationArtifact): DocumentInput => {
  let document = pager.lostDocuments.get(artifact);
  if (!document) pager.lostDocuments.set(artifact, (document = { kind: 'Document', definitions: [], documentId: artifact.name } as unknown as DocumentInput));
  return document;
};

/**
 * What a render shows when the parent hands over a new object for page one, before the
 * feed adopts it (see `adopt`): the list with that page one, when it is the whole list
 * or the same page as before; otherwise the list on screen, until the later pages are in again.
 */
export const handedOver = (feed: Feed, nested: Nested, value: unknown, callbacks: Callbacks, before: Shown | undefined): Shown => {
  const first = feed.pages[0]!;
  const view = viewOf(feed, first, resultFor(feed, nested, value));
  valueOf(feed, view, callbacks);
  const hasMore = callbacks.next(chainOf(feed, view, callbacks), view.param) != null;
  if (!before || !hasLaterPages(feed) || !hasMore) return listOf(feed, callbacks, [sourceOf(view)], hasMore);
  // The same page one as the feed has (see `reconcile`): the pages after it are still its own.
  const keep = reconcile(feed, first, view, 'render', callbacks) === 'keep';
  return (keep && consistent(feed, callbacks, view)) || repatched(feed, before, callbacks);
};
