/**
 * The mutation's side: the overlay a call starts with, what its result decides for each query on
 * screen, and a subscription event's patch.
 */
import type { Client } from '@urql/core';
import type { OperationArtifact } from '../index.ts';
import { features, notInstalled } from '../features.ts';
import type { Lists } from '../list-overlays.ts';
import type { Values } from '../written-values.ts';
import { currentReason } from '../reasons.ts';
import { everMounted } from '../views.ts';
import { type Changed, decidable, decide, decideChanged, type FeedOf, hasPlaces, type Result, type Verdict } from '../refetch-rule.ts';
import { warnUnbrought, warnUnmatched } from './warnings.ts';
import { confirm, coveredBy, heardOut, keepsValue, resettle, resultEntities, unblock } from './settle.ts';
import { forget, overlaps, update } from './review.ts';
import { expectStable } from './answers.ts';
import { activate, deactivate, refetchTypes, track } from './staleness.ts';
import { entityOf, sameContext } from './patching.ts';
import { collectResult, isObject, rebuildTypenames, unkeyedIn } from './entities.ts';
import { claim, instrument, release, settled, storeOf, typenamesIn } from './operations.ts';
import { deciding, type Entity, type Inserted, type Overlay, Ref, type Rule, type Scoped, type Store } from './model.ts';

declare const process: { env: { NODE_ENV?: string } };

let sequence = 0;

// ---------------------------------------------------------------------------
// The mutation's side
// ---------------------------------------------------------------------------

export interface Pending {
  /** The mutation succeeded: `data` is its result's data, `value` its root field's. */
  confirm(value: unknown, data: unknown): void;
  fail(): void;
}

/** What a mutation call was given, of what changes the screen. */
export interface Request {
  readonly optimistic?: unknown;
  /** Objects the result does not return, written with their type and key fields (`artifact.patch` says how to find them). */
  readonly patch?: unknown;
  readonly remove?: unknown;
  /** `existing: true`: the compiler found the value is query data, an object the server has already (see `Inserted.existing`). */
  readonly insert?: { readonly into?: unknown; readonly value?: unknown; readonly at?: 'start' | 'end'; readonly existing?: unknown; readonly edge?: unknown } | undefined;
  readonly refetch?: false | readonly string[] | undefined;
  /** A subscription event's insert or remove: the server's word, asked nothing (see `event`). */
  readonly event?: true | undefined;
  /** What the mutation or event was asked in (`contextOf` in directives.ts): the results it updates were asked in the same. */
  readonly context?: string | undefined;
}

export const asArray = (value: unknown): readonly unknown[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

/** The entry and the install call an optimistic value and `patch` need: said by the error of a call that has one without them. */
const PATCHES = ['@tactiql/runtime/patches', 'installPatches()'] as const;

/** The written values' part (written-values.ts): for a call with an optimistic value or `patch` (`call`), else for an overlay that has one. */
export function writtenPart(call = 'an optimistic value or patch'): Values {
  if (!features.patches) throw notInstalled(call, ...PATCHES);
  return features.patches;
}

/** The entry and the install call `insert` and `remove` need: said by the error of a call that has one without them. */
const LISTS = ['@tactiql/runtime/lists', 'installLists()'] as const;

/**
 * The lists' part (lists.ts): for a call with `insert` or `remove` (`call` names it), which throws
 * where it is not installed; else for an overlay that has lists, which only that part made.
 */
export function listsPart(call = 'insert or remove'): Lists {
  if (!features.lists) throw notInstalled(call, ...LISTS);
  return features.lists;
}

export function overlayFor(store: Store, artifact: OperationArtifact, request: Request, seq = ++sequence): Overlay {
  const shape = artifact.optimistic;
  // The optimistic value and `patch`: the written values' part (patches.ts), which code that writes one installs.
  const { entities, own, patched } = (shape && request.optimistic !== undefined) || (artifact.patch?.typed && request.patch !== undefined)
    ? writtenPart(`${artifact.name} with an optimistic value or patch`).overlay(artifact, request)
    : { entities: new Map<string, Entity>(), own: new Map<string, Entity>(), patched: new Map<string, Entity>() };
  // `remove` and `insert`: the lists' part (lists.ts), which code that calls one installs.
  const { removed, scoped, inserts } = request.remove !== undefined || request.insert !== undefined
    ? listsPart(`${artifact.name} with insert or remove`).overlay(store, artifact, request, seq)
    : { removed: new Map<string, Entity>(), scoped: [] as Scoped[], inserts: [] as Inserted[] };
  // A temporary key the server has returned an object for: that object too.
  for (const [from, alias] of store.aliases) {
    if (removed.has(from) && !removed.has(alias.key)) removed.set(alias.key, { typename: alias.typename, keys: alias.keys, fields: new Map() });
    for (const each of scoped) if (each.entity === from) scoped.push({ ...each, entity: alias.key, typename: alias.typename, keys: alias.keys });
    const entity = entities.get(from);
    if (entity && !entities.has(alias.key)) entities.set(alias.key, { typename: alias.typename, keys: alias.keys, fields: entity.fields });
  }
  const refetch = request.refetch;
  const overlay: Overlay = {
    seq,
    name: artifact.name,
    ...(request.event ? { event: true as const } : {}),
    context: request.context ?? '',
    shape,
    literal: request.optimistic,
    entities,
    removed,
    scoped,
    inserts,
    lists: new Set(),
    // Rule 4 asks again what the cache would refetch: by default everything, with a
    // `refetch` list the queries of its types, with `false` nothing; a list an object
    // was inserted into is asked again in any case.
    asks: (key) => {
      if (overlay.unsure) return true;
      // A result that patched the key in full says what the server held after it ran, but where
      // an earlier call of its fields answered after it, not in which order: only a request
      // from after them all settles that.
      if ((overlay.skips?.has(key) && !overlay.reordered) || (overlay.inserts.length > 0 && (listsPart().appendedTo(overlay, key) || listsPart().precedes(overlay, key)))) return false;
      if (refetch === undefined || overlay.inserts.some((inserted) => !inserted.quiet)) return true;
      // A list a remove takes the row out of, whose count a page reads: asked whatever refetch says.
      if (artifact.counted?.remove && overlay.scoped.some((each) => each.list)) return true;
      if (!refetch) return false;
      for (const view of store.views) {
        if (view.typenames?.some((typename) => refetch.includes(typename)) && [...view.shown()].some(([shown]) => shown === key)) return true;
      }
      return false;
    },
    keeps: refetch === false,
    strict: !!shape?.typed,
    patched,
    patch: request.patch,
    own,
    confirmed: false,
    settled: 0,
    wrote: 0,
    held: new Set(),
    later: new Map(),
    asked: new Set(),
    contested: false,
  };
  return overlay;
}

/**
 * What a mutation's result decides for each query key a mounted view with the lists shows
 * (see refetch-rule.ts): a key some view shows without them gets no verdict, and is asked
 * as before. None at all for a result without a keyed object.
 */
function decideViews(store: Store, artifact: OperationArtifact, data: unknown, overlay?: Overlay): Rule | undefined {
  const result = resultOf(artifact, data);
  if (!result) return undefined;
  const changed = overlay && changedOf(overlay);
  const verdicts = new Map<number, Verdict>();
  const unruled = new Set<number>();
  // The queries the cache would ask again: those that can contain a type of the result.
  const types = typenamesIn(data);
  for (const view of deciding(store)) {
    if (!view.typenames?.some((typename) => types.has(typename))) continue;
    const feed: FeedOf | undefined = view.stableUnder ? { stableUnder: view.stableUnder(), pages: [...view.shown()].map(([, data]) => data) } : undefined;
    for (const [key, shown] of view.shown()) {
      if (unruled.has(key) || verdicts.get(key)?.ask) continue;
      // Asked in other values of the config's operation directives: the result is not written into it, so the cache asks it.
      if (overlay && !sameContext(store, overlay, key)) {
        verdicts.set(key, { ask: true, rule: 'asked with other directive values' });
        continue;
      }
      // A page of a `{ previous }` feed the item was appended to the end of: what it shows is the patch.
      const quiet = overlay?.inserts.length ? listsPart().quietRule(overlay, key) : undefined;
      if (quiet) {
        verdicts.set(key, { ask: false, rule: quiet });
        continue;
      }
      if (overlay?.inserts.length && listsPart().follows(overlay, key)) {
        verdicts.set(key, FOLLOWS);
        continue;
      }
      if (overlay?.inserts.length && listsPart().precedes(overlay, key)) {
        verdicts.set(key, PRECEDES);
        continue;
      }
      if (!hasPlaces(view.places)) {
        unruled.add(key);
        verdicts.delete(key);
        continue;
      }
      const verdict = changed
        ? decideChanged(result, view.places!, view.typenames, shown, changed, (insertion) => listsPart().hasList(store, overlay!.inserts[changed.inserts.indexOf(insertion)]!, key, shown), data, feed)
        : decide(result, view.places!, view.typenames, shown, feed);
      // A field of `patch` the result does not carry: the query is asked for the server's value.
      const patched = overlay?.rules?.get(key);
      verdicts.set(key, patched && !verdict.ask ? { ask: true, rule: patched } : verdict);
      if (process.env.NODE_ENV !== 'production') expectStable(store, key, artifact, view.places!.name, verdicts.get(key)!, shown);
    }
  }
  // A view that left and would be asked mounted is let go: its next mount asks.
  for (const record of [...store.retired]) {
    if ([...record.data.keys()].some((key) => unruled.has(key) || verdicts.get(key)?.ask)) store.retired.delete(record);
  }
  const absent = new Map<number, string>();
  for (const view of store.views) {
    if (!hasPlaces(view.places) || view.typenames?.some((typename) => types.has(typename))) continue;
    const missing = artifact.typenames?.filter((typename) => artifact.entities?.[typename]?.keys.length && view.typenames?.includes(typename)) ?? [];
    if (missing.length) for (const [key] of view.shown()) absent.set(key, `the result names no ${missing.join(' or ')}`);
  }
  return { verdicts, ops: new Set(store.buffer), why: currentReason(), result, overlay, ...(absent.size ? { absent } : {}) };
}

/** A later page of a feed whose earlier page an insert has asked: the feed asks it, with the parameter that page's answer gives (see `follows`). */
export const FOLLOWS: Verdict = { ask: false, rule: 'asked after the page before it' };

/** A page before the one an insert put its row at the end of (see `precedes`). */
export const PRECEDES: Verdict = { ask: false, rule: 'before the page the row went into' };

/** Without the rule's verdicts (no view has the lists): those of the pages of `{ previous }` feeds the overlay appended to, and of the pages before or after one it inserted into. */
function appendedVerdicts(store: Store, overlay: Overlay): Map<number, Verdict> {
  const verdicts = new Map<number, Verdict>();
  for (const view of store.views) {
    for (const [key] of view.shown()) {
      const quiet = overlay.inserts.length ? listsPart().quietRule(overlay, key) : undefined;
      if (quiet) verdicts.set(key, { ask: false, rule: quiet });
      else if (overlay.inserts.length && listsPart().follows(overlay, key)) verdicts.set(key, FOLLOWS);
      else if (overlay.inserts.length && listsPart().precedes(overlay, key)) verdicts.set(key, PRECEDES);
    }
  }
  return verdicts;
}

/**
 * `insert` and `remove`: what they name beside the result (see `decideChanged`). What it
 * removes from one feed counts as removed: a query that holds it is asked.
 */
function changedOf(overlay: Overlay): Changed | undefined {
  if (!overlay.inserts.length && !overlay.removed.size && !overlay.scoped.length) return undefined;
  return {
    removed: new Map([...[...overlay.removed].map(([key, entity]) => [key, entity.typename] as const), ...overlay.scoped.map((each) => [each.entity, each.typename] as const)]),
    inserts: overlay.inserts.map((inserted) => ({ parent: inserted.feed !== undefined ? undefined : inserted.parent, parentType: inserted.parentType?.typename, key: inserted.key, type: inserted.type, at: inserted.at })),
  };
}

/** What the rule reads of a mutation's result (see refetch-rule.ts): none without a keyed object to go by. */
function resultOf(artifact: OperationArtifact, data: unknown): Result | undefined {
  const fields = artifact.entities;
  if (!fields || !isObject(data)) return undefined;
  const objects = new Map<string, Entity>();
  const direct = new Set<string>();
  for (const value of Object.values(data)) collectResult(value, fields, objects, direct);
  const keyNames = new Map(Object.entries(fields).filter(([, type]) => type.keys.length).map(([typename, type]) => [typename, type.keys] as const));
  const unkeyed = unkeyedIn(data, fields);
  const result: Result = {
    objects,
    direct,
    unkeyed,
    refOf: (value) => (value instanceof Ref ? value.entity : undefined),
    keyOf: (object) => entityOf(object, keyNames),
  };
  return decidable(result) ? result : undefined;
}

/**
 * What the rule decides for one query after a mutation's result: `shown` is the query's data
 * (its places and typenames from its artifact). Undefined where it does not decide (the
 * query is asked as before). For tests of the rule against the patch.
 */
export function verdictFor(mutation: OperationArtifact, data: unknown, query: Pick<OperationArtifact, 'open' | 'reads' | 'typenames' | 'pagedBy' | 'stableUnder'>, shown: unknown): Verdict | undefined {
  const result = resultOf(mutation, data);
  return result && hasPlaces(query) ? decide(result, query, query.typenames, shown) : undefined;
}

export const changes = (overlay: Overlay) => overlay.entities.size > 0 || overlay.removed.size > 0 || overlay.scoped.length > 0 || overlay.inserts.length > 0;

/**
 * Starts a mutation that is about to be sent: an overlay for what its `optimistic`,
 * `remove` and `insert` options show while it runs (none when they show nothing). Its
 * result patches what is on screen once it is in, with or without one.
 */
export function start(client: Client, artifact: OperationArtifact, request: Request): Pending {
  const store = storeOf(client);
  // The requests a mutation's result causes are sent while it passes the exchanges: from now on they are tracked.
  track(store);
  const overlay = overlayFor(store, artifact, request);
  store.mutations++;
  store.begun++;
  // The rule decides what the cache asks again: for a result that can hold keyed objects, while a mounted query has the lists.
  const ruled = request.refetch === undefined && !!artifact.entities && [...deciding(store)].some((view) => hasPlaces(view.places));
  // An append to a `{ previous }` feed (see `Inserted.quiet`): the cache's refetches of its pages are left out.
  // Any other insert into a feed: the pages after the one it asks are left out (see `follows`).
  const appending = overlay.inserts.some((inserted) => inserted.quiet || inserted.feed !== undefined);
  // What the cache let go of earlier is asked by the next mutation that would have asked it: its refetches are filtered too.
  const filtering = request.refetch !== undefined || ruled || appending || store.dropped.size > 0;
  if (filtering) {
    store.filtering++;
    instrument(store);
  }
  const pending = changes(overlay);
  if (pending) {
    for (const other of store.overlays) {
      // A mutation that answered before this one started ran before it; one still running may not have.
      if (!other.confirmed && overlaps(other, overlay)) other.contested = overlay.contested = true;
    }
    activate(store);
    store.overlays.push(overlay);
    rebuildTypenames(store);
    if (process.env.NODE_ENV !== 'production') {
      // Nothing mounted on the client yet (a hydration that has not rendered, code that runs at start-up): what is on
      // screen is known once the first views mounted.
      if (store.views.size || everMounted(store.client)) warnUnmatched(store, overlay);
      else (store.unchecked ??= []).push(overlay);
    }
    update(store);
  }
  let done = false;
  store.calls.add(overlay.seq);
  const settle = () => {
    done = true;
    store.calls.delete(overlay.seq);
    settled(store);
    if (!filtering) return;
    store.filtering--;
    // The cache's refetches this result asked for wait in the buffer, until the next microtask.
    queueMicrotask(() => release(store));
  };
  return {
    confirm(value, data) {
      if (done) return;
      // An insert whose object the result has as null (`createThread { thread: null, errors }`):
      // the server inserted nothing. The value leaves its list, which is not asked.
      if (overlay.inserts.length) overlay.inserts = overlay.inserts.filter((inserted) => !listsPart().insertsNothing(artifact, inserted.type, data));
      const carried = resultEntities(overlay, artifact, value, data);
      if (overlay.patched.size) writtenPart().uncarry(store, overlay, carried);
      // A list not asked again (`refetch: false`, the end of a `{ previous }` feed): a result without an object of the list's type, with
      // every field the value writes, to take the value's place leaves the row as the value wrote it, so the list is asked.
      // An existing object (query data as the value) is the server's already: it needs no result to replace it.
      for (const inserted of overlay.inserts) if (inserted.quiet && !inserted.existing && !listsPart().carries(inserted, value, artifact.entities)) inserted.quiet = false;
      // A row never leaves the screen because the result lacks a field its list reads: it keeps the value's, and the list is asked.
      for (const inserted of overlay.inserts) if (!inserted.existing && keepsValue(store, overlay, inserted, listsPart().reconciled(inserted, value, artifact.entities))) Object.assign(inserted, { kept: true, quiet: false });
      if (overlay.inserts.length) listsPart().owe(overlay);
      // Whether the refetches the cache asks for because of this result go out.
      const rule = (ruled ? decideViews(store, artifact, data, overlay) : undefined) ??
        (store.dropped.size || appending ? { verdicts: appendedVerdicts(store, overlay), ops: new Set(store.buffer), why: currentReason() } : undefined);
      // An insert's list is asked by tactiql itself once the result settled (rule 4): left alone
      // only where the cache asked it (urql's document cache), not with Graphcache.
      const asked = new Set([...(rule?.ops ?? [])].map((operation) => operation.key));
      const inserting = overlay.inserts.some((inserted) => !inserted.quiet);
      if (rule) overlay.skips = new Set([...rule.verdicts].flatMap(([key, verdict]) => (verdict.ask || (inserting && !asked.has(key)) ? [] : [key])));
      claim(store, typenamesIn(data), request.refetch === undefined, rule,
        request.refetch === undefined ? undefined : { refetch: request.refetch, why: currentReason() });
      settle();
      const from = store.tick;
      confirm(store, overlay, artifact, value, data, pending, carried);
      // What the refetch rule reads of the result: the staleness rule asks it of data that mounts later (see `stale`).
      const last = store.history.at(-1);
      const decidable = request.refetch === undefined && last && store.tick !== from && last.tick === store.tick ? resultOf(artifact, data) : undefined;
      if (decidable) last!.rule = { result: decidable, raw: data, changed: changedOf(overlay), inserts: [...overlay.inserts] };
      if (Array.isArray(request.refetch)) refetchTypes(store, request.refetch, undefined, overlay);
    },
    fail() {
      if (done) return;
      claim(store, new Set(), true);
      settle();
      heardOut(store);
      if (!pending) return;
      const covered = coveredBy(store, overlay);
      store.overlays = store.overlays.filter((candidate) => candidate !== overlay);
      forget(store);
      rebuildTypenames(store);
      if (!store.overlays.length) deactivate(store);
      for (const later of covered) resettle(store, later);
      unblock(store, overlay);
      update(store);
    },
  };
}

/**
 * A subscription event: its objects with key fields patch what is on screen, like a
 * mutation's result. Nothing is refetched, unless the subscription names types to.
 */
export function event(client: Client, artifact: OperationArtifact, data: unknown, refetch?: readonly string[], lists?: EventLists, context = ''): void {
  if (artifact.entities) {
    const part = lists?.insert || (lists?.remove !== undefined && lists.remove !== false) ? listsPart(`an event of ${artifact.name} with insert or remove`) : undefined;
    const store = storeOf(client);
    const overlay = overlayFor(store, artifact, { refetch: refetch ?? false, event: true, context });
    confirm(store, overlay, artifact, undefined, data, false);
    // A mutation from before it runs: its answer is checked against the event, which the cache may show without an
    // overlay (or with one it lets go of when the cache agrees).
    if (store.calls.size && changes(overlay)) store.heard.push(overlay);
    if (process.env.NODE_ENV !== 'production' && artifact.kind === 'subscription' && !refetch?.length) warnUnbrought(store, overlay, artifact);
    // The root field's value: what `insert` puts in a list and `remove` takes out.
    const root = isObject(data) ? Object.values(data)[0] : undefined;
    if (lists?.insert) part!.eventInsert(store, artifact, root, data, lists, context);
    if (lists?.remove !== undefined && lists.remove !== false) part!.eventRemove(store, artifact, root, data, lists.remove, context);
  }
  if (refetch?.length) refetchTypes(storeOf(client), refetch);
}

/**
 * A subscription stream's `insert` and `remove`, as the render that shows it gave them
 * (compiled: `into` is the list's place, as a mutation's), and the overlay of each list its
 * events went into, which the next event of that list joins.
 */
export interface EventLists {
  insert?: { readonly into?: unknown; readonly at?: unknown } | undefined;
  remove?: unknown;
  readonly overlays: Map<string, unknown>;
  /** A bounded list that shows all of it was said once (development). */
  full?: boolean;
}
