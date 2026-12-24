/**
 * The lists of `insert` and `remove`: an object a mutation or a subscription's event shows in a
 * list (a list read from query data, a feed, a list a definition handed out) or hides from lists
 * until those lists are asked again. The store of mutations (optimistic.ts) hands each overlay's
 * lists to this part, which `installLists()` (lists.ts) puts in the runtime's slot.
 */
import { asArray, type Entity, entityOf, type Inserted, isObject, keyOf, type Overlay, type Request, type Scoped, type Store } from './optimistic.ts';
import type { OperationArtifact } from './index.ts';
import { feedOf } from './views.ts';
import { lastTag } from './reasons.ts';
import { pass } from './list-overlays/pass.ts';
import { appendedTo, feedListsIn, feedsMoved, follows, insertPage, originOf, owe, pageListOf, pageOf, precedes, quietRule } from './list-overlays/feeds.ts';
import { argumentValuesOf, hasList, listPlaceOf, listsIn, readListOf, serverListOf, shownLength, variablesOf } from './list-overlays/read-lists.ts';
import { eventInsert, eventRemove } from './list-overlays/events.ts';
import { carries, follow, insertsNothing, leftByRemove, reconciled } from './list-overlays/results.ts';
import { holdKeys } from './list-overlays/temporary-keys.ts';

export { type Pass, insertKeysComputed, insertItemsCopied, insertsLookedAt } from './list-overlays/pass.ts';
export { serverKeyCount } from './list-overlays/temporary-keys.ts';

declare const process: { env: { NODE_ENV?: string } };

/** The lists a call's `remove` and `insert` change: the objects it hides from every list, from one list, and those it shows. */
function overlayLists(store: Store, artifact: OperationArtifact, request: Request, seq: number): { removed: Map<string, Entity>; scoped: Scoped[]; inserts: Inserted[] } {
  holdKeys(store.client);
  const removed = new Map<string, Entity>();
  const scoped: Scoped[] = [];
  const remove = request.remove;
  // `remove: { from, value }`: the compiler wrote a feed as `{ feed, type, edge }`, a list read from query data as an
  // insert's (`{ parent, key, type, edge }`, `{ list, type, edge }`). Null where the page read none: nothing to hide.
  const from = isObject(remove) && 'from' in remove && 'value' in remove && !('__typename' in remove) ? remove.from : undefined;
  if (isObject(from) && !('feed' in from)) {
    const read = readListOf(store, from, artifact.entities);
    for (const item of read ? asArray((remove as Record<string, unknown>).value) : []) {
      const found = keyOf(item, artifact.entities);
      if (found) scoped.push({ seq, entity: found.key, typename: found.typename, keys: found.keys, list: read });
    }
  } else if (isObject(from)) {
    const shows = 'feed' in from ? feedOf(from.feed) : undefined;
    for (const item of shows?.keys.length ? asArray((remove as Record<string, unknown>).value) : []) {
      const found = keyOf(item, artifact.entities);
      if (found) scoped.push({ seq, entity: found.key, typename: found.typename, keys: found.keys, feed: from.feed, client: store.client, origin: originOf(shows!), pages: shows!.keys, owner: shows!.given?.owner });
    }
  } else if (from === undefined) {
    for (const item of asArray(remove)) {
      const found = keyOf(item, artifact.entities);
      if (found) removed.set(found.key, { typename: found.typename, keys: found.keys, fields: new Map() });
    }
  }
  const inserts: Inserted[] = [];
  const insert = request.insert;
  const into = insert?.into;
  const value = insert?.value;
  if (isObject(into) && isObject(value) && typeof into.type === 'string') {
    const at = insert!.at === 'end' ? 'end' : 'start';
    const found = keyOf(value, artifact.entities, into.type);
    const feed = 'feed' in into ? into.feed : undefined;
    // `into: timeline`, a list a definition handed out: where it shows now, found by identity.
    const listed = 'list' in into ? listPlaceOf(store, into.list) : undefined;
    const parent = feed !== undefined ? undefined
      : listed ? (listed.place.path.length ? keyOf(listed.parent, artifact.entities) : null)
      : into.parent === null ? null : keyOf(into.parent, artifact.entities);
    const shows = feed !== undefined ? feedOf(feed) : undefined;
    // Its object without key fields: the list at its place.
    const place = listed && parent === undefined ? listed.place : undefined;
    if (found && (feed !== undefined ? shows?.keys.length : parent !== undefined || place)) {
      // A list bounded by `first` that shows that many: the server's list does not have an item past its end.
      const bound = at === 'end' && feed === undefined && isObject(into.args) && typeof into.args.first === 'number' ? into.args.first : undefined;
      const server = listed ? listed.server : feed === undefined ? serverListOf(into) : {};
      const full = bound !== undefined && request.refetch === false && shownLength(store, { parent: parent === null ? null : parent?.key, place, key: listed ? listed.key : typeof into.key === 'string' ? into.key : undefined, variables: listed ? listed.variables : variablesOf(into), argumentValues: argumentValuesOf(into), ...server }) >= bound ? bound : undefined;
      inserts.push({
        seq,
        parent: parent === null ? null : parent?.key,
        parentType: parent ? { typename: parent.typename, keys: Object.keys(parent.keys) } : undefined,
        place,
        key: listed ? listed.key : typeof into.key === 'string' ? into.key : undefined,
        variables: listed ? listed.variables : variablesOf(into),
        argumentValues: argumentValuesOf(into),
        ...server,
        feed,
        client: store.client,
        origin: shows && originOf(shows),
        owner: shows?.given?.owner,
        edge: typeof into.edge === 'string' ? into.edge : undefined,
        ...(isObject(insert!.edge) ? { edgeFields: insert!.edge } : {}),
        type: into.type,
        value,
        entity: found.key,
        at,
        // Not where a page reads what the row changes and the client cannot write (the connection's count, its cursors).
        quiet: (at === 'end' && !!shows?.appends) || (request.refetch === false && full === undefined && !artifact.counted?.insert),
        appended: at === 'end' && !!shows?.appends,
        called: lastTag(store.client),
        ...(insert!.existing === true ? { existing: true as const } : {}),
        promised: request.refetch === false,
        full,
        ...(request.event ? { event: true as const } : {}),
        page: shows && insertPage(shows, at),
      });
    }
  }
  return { removed, scoped, inserts };
}

const broken = new WeakSet<Inserted>();

/**
 * Development: the list's first answer from after a call that inserted with `refetch: false`
 * checks the developer's word, that the server's list has the object at `at`. Said once per
 * insert when it has it elsewhere, or not at all.
 */
function checkPromise(store: Store, overlay: Overlay, key: number, data: unknown): void {
  for (const inserted of overlay.inserts) {
    if (!inserted.promised || !inserted.quiet || broken.has(inserted)) continue;
    const lists = inserted.feed !== undefined ? feedListsIn(data) : listsIn(store, inserted, key, data);
    if (!lists.length) continue;
    const itemKey = (item: unknown) => (isObject(item) ? entityOf(item, store.typenames) : undefined);
    const holding = lists.find((items) => items.some((item) => itemKey(item) === inserted.entity));
    // A feed's page that does not hold it: another page may (or, at the end of a feed with more to load, none yet).
    if (!holding && inserted.feed !== undefined) continue;
    const index = holding ? holding.findIndex((item) => itemKey(item) === inserted.entity) : -1;
    const expected = inserted.at === 'start' ? 0 : holding ? holding.length - 1 : -1;
    if (holding && index === expected) continue;
    broken.add(inserted);
    // The list by its field (a feed's as its page's document has it), else its response key; left out where neither is known.
    const name = inserted.field ?? inserted.key ?? (inserted.feed !== undefined ? pageListOf(store, key, inserted.origin?.list)?.field : undefined);
    const list = `${inserted.type} list${name !== undefined ? ` ${name}` : ''}`;
    if (inserted.event) {
      console.warn(
        `tactiql: an event of ${overlay.name} inserted ${inserted.entity} at the ${inserted.at} of ${list}, ` +
          `and the server's list ${holding ? `has it at ${index} of ${holding.length}` : 'does not have it'}: the list shows the server's order now. ` +
          'Insert at the end the server adds to (a newest-last list: at: \'end\'), or into a list ordered as the events come.',
      );
      continue;
    }
    console.warn(
      `tactiql: ${overlay.name} inserted ${inserted.entity} at the ${inserted.at} of ${list} with refetch: false, ` +
        `and the server's list ${holding ? `has it at ${index} of ${holding.length}` : 'does not have it'}. With refetch: false the row stays where ` +
        'insert.at put it until the list is next asked: leave refetch: false out where the server may put it elsewhere (a filter, another order).',
    );
  }
}

/** What the store of mutations asks of the lists (see `installLists`). */
export const lists = {
  pass,
  overlay: overlayLists,
  hasList,
  follows,
  precedes,
  owe,
  checkPromise,
  feedsMoved,
  pageOf,
  appendedTo,
  quietRule,
  eventInsert,
  eventRemove,
  leftByRemove,
  carries,
  insertsNothing,
  reconciled,
  follow,
  holdKeys,
};
export type Lists = typeof lists;
