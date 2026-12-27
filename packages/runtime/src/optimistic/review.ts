/**
 * Letting go: whether the data a key shows now lets each confirmed overlay it holds go (rules 1 to 4),
 * and the release of keys no view shows.
 */
import type { Client } from '@urql/core';
import { cachelessFrom, readCache } from '../client/answers.ts';
import { because, peeking } from '../reasons.ts';
import type { View } from '../views.ts';
import { passedSince } from '../ledger.ts';
import { listOf } from '../refetch-rule.ts';
import { running } from './settle.ts';
import { listsPart } from './mutations.ts';
import { deactivate, keyState } from './staleness.ts';
import { applicable, apply, equal, merge, patchWith, shapesOf, writesShown } from './patching.ts';
import { ALIAS, rebuildTypenames, UNCARRIED } from './entities.ts';
import { stores } from './operations.ts';
import { type Entity, type KeyState, type Overlay, Refs, RETIRED_OVERLAYS, type Store, Written } from './model.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * Decides, for each confirmed overlay a key holds, whether the data the key shows now
 * lets it go: data from a request sent after the mutation settled (rule 2), or data
 * that agrees with it (rule 1), as long as no request from before is still on its way
 * to overwrite it, and no earlier mutation that writes the same fields is still running.
 * Data from before that disagrees, with nothing newer on its way, asks for the key
 * again, once: that covers a fetch that swallowed the cache's refetch, and a query the
 * cache did not refetch (rule 4: it may have no subscription yet, or no cache that
 * knows the mutation's types), at the cost of one request.
 */
export function review(store: Store, key: number, data: unknown): void {
  // A view still shows an older result of the key: the overlays apply to that until it shows this one.
  for (const view of store.views) if (view.holds?.(key)) return;
  const state = keyState(store, key);
  let changed = false;
  for (const overlay of [...store.overlays].reverse()) {
    if (!overlay.confirmed || !overlay.held.has(key) || covering(store, overlay)) continue;
    // A request from before that is never seen answering (its result came in the same
    // render as another) holds an overlay only until a second answer from after.
    if (before(state, overlay) && (overlay.later.get(key) ?? 0) < 2) continue;
    // A request on its way to the network (a normalized cache refetching a query of the
    // result's types sends one with its own policy) answers before anything is asked. One
    // whose answer reached the cache (see `answered`) is not on its way: a later answer
    // from before can have overwritten it there.
    const coming = [...state.pending].some((at) => at > overlay.settled && !state.inCache.includes(at)) || [...(store.wire.get(key) ?? [])].some((sent) => !sent.left);
    const blocked = overlay.contested && running(store, overlay);
    if ((state.answer > overlay.settled && newEnough(store, overlay, key)) || (!overlay.lists.has(key) && agreesFor(store, overlay, key, data))) {
      if (process.env.NODE_ENV !== 'production' && state.answer > overlay.settled && overlay.inserts.length) listsPart().checkPromise(store, overlay, key, data);
      overlay.held.delete(key);
      overlay.later.delete(key);
      // What the key shows is as new as the overlay: a remount need not ask again.
      store.freshAt.set(key, store.tick);
      changed = true;
    } else if (
      !coming && !blocked &&
      (overlay.asks(key) || (!overlay.keeps && uncarriedShown(store, overlay, key, data) !== undefined)) &&
      !overlay.asked.has(key) && !store.reexecuting.get(key)?.includes(overlay)
    ) {
      // A contest is asked once its last mutation answered: a request before that settles nothing.
      // Ask again, and keep the overlay until that is in.
      const asking = store.reexecuting.get(key);
      if (asking) asking.push(overlay);
      else {
        store.reexecuting.set(key, [overlay]);
        setTimeout(() => reexecute(store, key), 0);
      }
    }
  }
  if (changed) update(store);
}

/**
 * Rule 1: whether data from before lets the overlay go because it agrees with it. A
 * contested overlay needs data from after it wherever the data shows a field it writes: one
 * that shows its objects and none of those fields shows nothing the order of the mutations
 * decides (a ticket query that reads no `commentCount`, beside two patches of it).
 */
export const agreesFor = (store: Store, overlay: Overlay, key: number, data: unknown): boolean =>
  // An earlier call of its fields answered after it: what the cache holds now may be that answer, which data on
  // screen from before it does not show yet. Only data from after lets the overlay go.
  !overlay.reordered &&
  agrees(store, overlay, key, data) && !((contested(store, overlay, key) || overlay.strict) && writesShown(data, overlay.entities, store.typenames) !== undefined) &&
  !(overlay.uncarried?.size && writesShown(data, overlay.uncarried, store.typenames) !== undefined) &&
  uncarriedShown(store, overlay, key, data) === undefined;

/**
 * Once confirmed: where data shows a value the optimistic value wrote whole that the result does
 * not carry (a read with a variable argument, `reactors(first: $n)`, which the mutation could not
 * repeat), as `Type.field`: the overlay keeps the written value there until data from after the
 * mutation, and asks for it once unless the call said `refetch: false`.
 */
function uncarriedShown(store: Store, overlay: Overlay, key: number, data: unknown): string | undefined {
  if (!overlay.confirmed || ![...overlay.entities.values()].some((entity) => [...entity.fields.values()].some((field) => field instanceof Written && !(field instanceof Refs)))) return undefined;
  const used: unknown[] = [];
  apply(data, merge([overlay]), store.typenames, shapesOf(store, key), used, key, store.variables.get(key));
  const at = used.indexOf(UNCARRIED);
  if (at < 0) return undefined;
  const own = String(used[at + 1]);
  const name = String(used[at + 2]);
  return `${own.slice(0, own.indexOf(':'))}.${ALIAS.exec(name)?.[1] ?? name}`;
}

/**
 * Whether the overlay's contest still keeps data that agrees from letting it go: while a
 * mutation it was with runs, and after, where the key is asked again (a request from after
 * them all tells the order the server ran them in). Where nothing asks, the last result
 * is the last word (rule 5).
 */
const contested = (store: Store, overlay: Overlay, key: number): boolean =>
  overlay.contested && (overlay.asks(key) || running(store, overlay));

/**
 * Whether the data the cache holds for the key may be newer than the overlay, by the ledger:
 * with `afterCacheExchange()`, only when the newest answer it passed for the key answers a
 * request sent after the overlay settled. The store's own count (`state.answer`) guesses which
 * request an answer is for from the operation it is handed out with, which a normalized cache
 * sets to its latest one for the key: a mutation's re-ask on its way gets the answer of an
 * older request under its own operation (and a reader that mounts then reads it from the
 * cache). Without the exchange (an app's own client) the guess stands: see
 * overlay-older-answer.test.ts for the case it gets wrong.
 */
const newEnough = (store: Store, overlay: Overlay, key: number): boolean => passedSince(store.client, key, overlay.wrote) !== false;

/** Whether a request sent before the overlay settled may still answer for the key. */
export const before = (state: KeyState, overlay: Overlay): boolean =>
  state.unknown || [...state.pending].some((at) => at <= overlay.settled);

/** Whether two overlays write a field of the same object. */
export function overlaps(a: Overlay, b: Overlay): boolean {
  for (const [key, entity] of a.entities) {
    const other = b.entities.get(key);
    if (other && [...entity.fields.keys()].some((name) => other.fields.has(name))) return true;
  }
  return false;
}

/**
 * Whether one overlay shows in a list an object the other hides from lists (`insert` and `remove`
 * of the same object): which of the two applies last decides whether the list shows it.
 */
export function showsHidden(a: Overlay, b: Overlay): boolean {
  const hides = (overlay: Overlay, entity: string) => overlay.removed.has(entity) || overlay.scoped.some((each) => each.entity === entity);
  return a.inserts.some((inserted) => hides(b, inserted.entity)) || b.inserts.some((inserted) => hides(a, inserted.entity));
}

/**
 * Whether an earlier mutation still running writes what the overlay writes, or shows or hides in
 * a list the object it hides or shows: letting go would show its value, or bring back the row.
 */
const covering = (store: Store, overlay: Overlay): boolean =>
  store.overlays.some((other) => other.seq < overlay.seq && !other.confirmed && (overlaps(other, overlay) || showsHidden(other, overlay)));

/**
 * Whether what the cache holds for the key now lets the overlays go: a normalized cache has the
 * mutation's result in it already, and a view shows it once it reads (a call site that committed
 * reads in an effect after, which may run after the ask was due). Nothing is asked then.
 */
function cacheAgrees(store: Store, overlays: readonly Overlay[], key: number): boolean {
  const asked = store.variables.get(key);
  // Without a cache a `cache-only` read would go to the network.
  if (!asked?.document || cachelessFrom(store.client) !== false) return false;
  const data = readCache(store.client, asked.document, asked.variables ?? {}, peeking({}))?.data;
  return data != null && overlays.every((overlay) => !overlay.lists.has(key) && agreesFor(store, overlay, key, data));
}

function reexecute(store: Store, key: number): void {
  const overlays = store.reexecuting.get(key);
  if (!overlays) return;
  if (cacheAgrees(store, overlays, key)) return void store.reexecuting.delete(key);
  // Asked again for one mutation: that is why. For several (the mutations of a contest, asked
  // once after the last answered), the latest call's. A key that shows a field of its `patch`
  // the result does not carry says which (`cause.rule`).
  const only = overlays.length ? overlays.reduce((latest, each) => (each.seq > latest.seq ? each : latest)) : undefined;
  const ask = (view: View, data: unknown) => {
    // An event the answer said otherwise of carries its rule in `why` (see `answeredOver`).
    const rule = only && !only.unsure && (only.rules?.get(key) ?? overlayRule(store, only, data));
    const why = rule && only!.why?.cause ? { ...only!.why, cause: { ...only!.why.cause, rule } } : only?.why;
    return why ? because(why, () => view.reexecute(key)) : view.reexecute(key);
  };
  for (const view of store.views) {
    for (const [shown, data] of view.shown()) {
      if (shown === key && ask(view, data)) return;
    }
  }
  // No view could ask: the next review asks again.
  store.reexecuting.delete(key);
}

/**
 * Why a key an overlay holds is asked for the server's answer, in the rule's words: what it
 * removes (`Ticket removed`), the list it inserts into (`inserts into Ticket.comments`), or the field it
 * writes that the key shows (`writes Todo.done`).
 */
export function overlayRule(store: Store, overlay: Overlay, data: unknown): string | undefined {
  if (overlay.removed.size || overlay.scoped.length) {
    return `${[...new Set([...[...overlay.removed.values()].map((entity) => entity.typename), ...overlay.scoped.map((each) => each.typename)])].join(', ')} removed`;
  }
  if (overlay.inserts.length) {
    const lists = overlay.inserts.map((inserted) => listOf({ parent: inserted.feed !== undefined ? undefined : inserted.parent, parentType: inserted.parentType?.typename, key: inserted.key, type: inserted.type, at: inserted.at }));
    return `inserts into ${[...new Set(lists)].join(', ')}`;
  }
  // A field the call wrote (`optimistic`, `patch`) before one its result carries beside it: close writes Issue.state, not Issue.body.
  const written = new Map([...overlay.own, ...overlay.patched]);
  const own = new Map<string, Entity>();
  for (const [key, entity] of overlay.entities) {
    const fields = written.get(key)?.fields;
    const kept = fields && new Map([...entity.fields].filter(([name]) => fields.has(name)));
    if (kept?.size) own.set(key, { ...entity, fields: kept });
  }
  const field = writesShown(data, own, store.typenames) ?? writesShown(data, overlay.entities, store.typenames);
  return field && `writes ${field}`;
}

/**
 * Whether dropping a confirmed overlay from a key changes nothing: the key shows the
 * same without it, and would show the same if the mutations still running failed.
 */
function agrees(store: Store, overlay: Overlay, key: number, data: unknown): boolean {
  const others = applicable(store, key, overlay);
  if (!equal(patchWith(store, key, data, [...others, overlay].sort(bySeq)), patchWith(store, key, data, others))) return false;
  const confirmed = applicable(store, key, overlay, true);
  return equal(patchWith(store, key, data, [...confirmed, overlay].sort(bySeq)), patchWith(store, key, data, confirmed));
}

export const bySeq = (a: Overlay, b: Overlay) => a.seq - b.seq;

/** A view shows another key than before: keys no view shows any more are released, after the current task. */
export function moved(client: Client): void {
  const store = stores.get(client);
  if (store?.overlays.length) setTimeout(() => sweep(store), 0);
}

/** Whether a mutation asked the key again and no answer from after it is in (the request failed): the key's next mount asks. */
export function owes(client: Client, key: number): boolean {
  return !!stores.get(client)?.overlays.some((overlay) => overlay.confirmed && (overlay.held.has(key) ? overlay.asked.has(key) : overlay.inserts.length > 0 && listsPart().follows(overlay, key)));
}

/** Rule 3, and cleanup: keys no view shows are released; overlays that hold no key are dropped. */
export function sweep(store: Store): void {
  const live = new Set<number>();
  for (const view of store.views) {
    for (const [key] of view.shown()) live.add(key);
    for (const key of view.replacing?.() ?? []) live.add(key);
  }
  // A view that left keeps the patches over its keys for their next mount, up to `RETIRED_OVERLAYS` each.
  for (const record of [...store.retired]) {
    const keys = [...record.data.keys()];
    if (keys.some((key) => live.has(key) || store.overlays.filter((overlay) => overlay.confirmed && overlay.held.has(key)).length > RETIRED_OVERLAYS)) store.retired.delete(record);
    else for (const key of keys) live.add(key);
  }
  let changed = false;
  for (const overlay of store.overlays) {
    if (!overlay.confirmed) continue;
    for (const key of overlay.held) {
      if (!live.has(key)) {
        overlay.held.delete(key);
        changed = true;
      }
    }
  }
  if (changed) update(store);
  else prune(store);
}

/** Drops confirmed overlays that no key holds any more. */
function prune(store: Store): boolean {
  const kept = store.overlays.filter((overlay) => !overlay.confirmed || overlay.held.size);
  if (kept.length === store.overlays.length) return false;
  store.overlays = kept;
  forget(store);
  rebuildTypenames(store);
  if (!kept.length) deactivate(store);
  return true;
}

/** Aliases of inserts whose overlay is gone. */
export function forget(store: Store): void {
  for (const [from, alias] of store.aliases) if (!store.overlays.includes(alias.owner)) store.aliases.delete(from);
}

/** What `patch` returns may have changed: views check, after the current render or event. */
export function update(store: Store): void {
  prune(store);
  store.version++;
  if (store.notifying) return;
  store.notifying = true;
  queueMicrotask(() => {
    store.notifying = false;
    for (const view of [...store.views]) view.changed();
  });
}
