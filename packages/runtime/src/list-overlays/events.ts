/**
 * `insert` and `remove` of a subscription: each event's object shown in a list once, or hidden from
 * the lists, until those lists are asked again.
 */
import { coming, confirm, type EntityFields, type EventLists, isObject, keyOf, type Overlay, overlayFor, patched, rebuildTypenames, sameContext, type Store, update } from '../optimistic.ts';
import type { OperationArtifact } from '../index.ts';
import { now } from '../ledger.ts';
import { hasList } from './read-lists.ts';

declare const process: { env: { NODE_ENV?: string } };

/** The request log's words for a list an event of a subscription went into, as `tactiql print` says them. */
export const eventRule = (at: 'start' | 'end') => `an event's row: it is at the ${at} until the list is next asked`;

/** The request log's words for a list a call inserted into with `refetch: false`, as `tactiql print` says them. */
export const promisedRule = (at: 'start' | 'end') => `you said refetch: false; the row is at the ${at} until the list is next asked`;

const identities = new WeakMap<object, number>();

let identity = 0;

const idOf = (value: unknown) => {
  if (!isObject(value) && !Array.isArray(value)) return JSON.stringify(value ?? null);
  let id = identities.get(value as object);
  if (id === undefined) identities.set(value as object, (id = ++identity));
  return `#${id}`;
};

/** Which list an event's insert names: its feed, or its parent's key (by key fields), field and arguments. */
function listIdOf(into: Record<string, unknown>, fields: EntityFields | undefined): string {
  if ('feed' in into) return `feed ${idOf(into.feed)}`;
  if ('list' in into) return `list ${idOf(into.list)}`;
  const parent = into.parent === null ? 'root' : keyOf(into.parent, fields)?.key ?? idOf(into.parent);
  return `${parent} ${String(into.key)} ${JSON.stringify(into.args ?? null)}`;
}

/** The event's object of the list's type: what the field returns, or a field of it (a payload's), as a mutation's result takes an insert's place. */
function eventObject(root: unknown, type: string, fields: EntityFields | undefined): Record<string, unknown> | undefined {
  const candidates = isObject(root) ? [root, ...Object.values(root).filter(isObject)] : [];
  const keyed = candidates.filter((candidate) => keyOf(candidate, fields, type) !== undefined);
  // Of the list's type where it says so (a payload's `reply` beside its `thread`); a member of an interface or union otherwise.
  return keyed.find((candidate) => candidate.__typename === type) ?? keyed[0];
}

/**
 * `insert` of a subscription: each event's object shows in the list at `at`, once (a row the
 * list has, the one a mutation of this page inserted too, is not added again), and nothing is
 * asked. The events of one stream into one list join one overlay, held on the list until a
 * request sent after the latest event answers for it; under `<Later>`, on a query whose parts
 * are still coming, until the part shows the list. A list bounded by `first` that shows all of
 * it gets nothing at its end: the server's list would not have the row either.
 */
export function eventInsert(store: Store, artifact: OperationArtifact, root: unknown, data: unknown, lists: EventLists, context: string): void {
  const into = lists.insert!.into;
  if (!isObject(into) || typeof into.type !== 'string') return;
  const object = eventObject(root, into.type, artifact.entities);
  if (!object) return;
  const at = lists.insert!.at === 'end' ? 'end' : 'start';
  const fresh = overlayFor(store, artifact, { insert: { into, value: object, at }, refetch: false, event: true, context });
  const inserted = fresh.inserts[0];
  if (!inserted) return;
  if (inserted.full !== undefined) {
    if (process.env.NODE_ENV !== 'production' && !lists.full) {
      lists.full = true;
      console.warn(
        `tactiql: an event of ${artifact.name} goes at the end of a ${inserted.type} list bounded by first: ${inserted.full}, which shows all of it, ` +
          'so it is not shown: the server\'s list would not have it either. A list that grows as events come is a feed: startPages() with { previous }, read from its end.',
      );
    }
    return;
  }
  const id = listIdOf(into, artifact.entities);
  const held = lists.overlays.get(id) as Overlay | undefined;
  if (held && store.overlays.includes(held)) {
    if (!held.inserts.some((each) => each.entity === inserted.entity)) held.inserts.push(inserted);
    // Only data from a request sent after the latest event lets the list go.
    held.settled = store.clock;
    held.wrote = now(store.client);
    patched(store, [inserted.type]);
    for (const view of store.views) {
      for (const [key, shown] of view.shown()) {
        if (!hasList(store, inserted, key, shown) || !sameContext(store, held, key)) continue;
        held.held.add(key);
        held.lists.add(key);
      }
    }
    for (const key of coming(store, [inserted.type])) {
      if (!sameContext(store, held, key)) continue;
      held.held.add(key);
      held.lists.add(key);
    }
    rebuildTypenames(store);
    update(store);
    return;
  }
  confirm(store, fresh, artifact, root, data, false);
  if (store.overlays.includes(fresh)) lists.overlays.set(id, fresh);
}

/**
 * `remove` of a subscription: `true` takes the event's object (or the keyed object of its
 * payload) out of every list, a typename the object of that type the event's ID names, and
 * `{ from: feed }` takes it out of that feed only. Nothing is asked.
 */
export function eventRemove(store: Store, artifact: OperationArtifact, root: unknown, data: unknown, remove: unknown, context: string): void {
  let request: unknown;
  if (remove === true) request = [root, ...(isObject(root) ? Object.values(root) : [])].find((candidate) => isObject(candidate) && keyOf(candidate, artifact.entities));
  else if (typeof remove === 'string') {
    const keys = artifact.entities?.[remove]?.keys;
    if (keys?.length === 1 && (typeof root === 'string' || typeof root === 'number')) request = { __typename: remove, [keys[0]!]: root };
  } else if (isObject(remove) && 'from' in remove) {
    const value = [root, ...(isObject(root) ? Object.values(root) : [])].find((candidate) => isObject(candidate) && keyOf(candidate, artifact.entities));
    if (value) request = { from: remove.from, value };
  }
  if (request === undefined) return;
  const overlay = overlayFor(store, artifact, { remove: request, refetch: false, event: true, context });
  confirm(store, overlay, artifact, root, data, false);
}
