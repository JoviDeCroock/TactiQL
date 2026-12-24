/**
 * A mutation settled: its overlay confirmed with the server's objects (or taken back), what it
 * removes let go of, and the overlays and events it is ordered against (rule 5).
 */
import type { OperationArtifact } from '../index.ts';
import { currentReason } from '../reasons.ts';
import { now } from '../ledger.ts';
import { changes, listsPart, writtenPart } from './mutations.ts';
import { agreesFor, before, bySeq, forget, overlaps, review, showsHidden, sweep, update } from './review.ts';
import { activate, deactivate, keyState, patched } from './staleness.ts';
import { applicable, apply, contains, equal, merge, patchWith, sameContext, shapesOf } from './patching.ts';
import { collectResult, isObject, rebuildTypenames } from './entities.ts';
import { deciding, type Entity, type Inserted, type Overlay, type Store } from './model.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * The objects of a mutation's result, with the values of those its optimistic value names
 * where the result has them (a typed patch keeps its own): what `patch` does not write.
 */
export function resultEntities(overlay: Overlay, artifact: OperationArtifact, value: unknown, data: unknown): Map<string, Entity> {
  const entities = new Map<string, Entity>();
  if (artifact.entities) collectResult(data, artifact.entities, entities);
  if (overlay.shape?.typed) for (const [key, entity] of overlay.entities) entities.set(key, entity);
  else if (overlay.shape && overlay.literal !== undefined) writtenPart().collect(overlay.literal, value, overlay.shape, entities);
  return entities;
}

/**
 * The mutation's result came out of the exchanges (the cache has seen it; refetches it
 * causes are sent after this). The overlay takes the server's values (every object with
 * key fields in the result, and those the literal names where the result has them: one
 * the result has `null` or another object in place of is not confirmed) and holds every
 * key whose data does not agree with them yet, or that a request from before may still
 * overwrite. A typed patch, `remove` and `insert` keep what they show: the result does
 * not have it.
 */
export function confirm(
  store: Store,
  overlay: Overlay,
  artifact: OperationArtifact,
  value: unknown,
  data: unknown,
  pending: boolean,
  carried = resultEntities(overlay, artifact, value, data),
): void {
  const covered = pending ? coveredBy(store, overlay) : [];
  const entities = carried;
  /** Keys of responses still coming in parts that an event's insert waits on (see `coming`). */
  let waiting: number[] = [];
  // `patch` keeps what the result does not carry: the server's values are not in it.
  for (const [key, entity] of overlay.patched) {
    const returned = entities.get(key);
    if (!returned) entities.set(key, { ...entity, fields: new Map(entity.fields) });
    else for (const [name, field] of entity.fields) if (!returned.fields.has(name)) returned.fields.set(name, field);
  }
  overlay.entities = entities;
  overlay.confirmed = true;
  overlay.why ??= currentReason();
  // Rule 5: the results that answered before this one lose the fields it writes to it.
  if (pending) outdate(store, overlay);
  if (pending && overlay.inserts.length) {
    overlay.inserts = overlay.inserts.map((inserted) => {
      const next = listsPart().reconciled(inserted, value, artifact.entities, inserted.kept);
      if (next.entity !== inserted.entity) listsPart().follow(store, overlay, inserted, next, artifact.entities);
      return next;
    });
  }
  // The objects the result returns are older as a whole (it may change what it does not carry,
  // as the refetch rule says of a query on screen), and so are the lists `remove` and `insert`
  // change; what `patch` (or a typed patch) writes beside the result, field by field. That
  // includes a field it writes on an object the result returns without it (`todoCount` of the
  // returned author): the refetch rule, which goes by the result, may leave a query of the
  // object alone, and a normalized cache keeps the old value of the field.
  const returned = new Map<string, Entity>();
  if (artifact.entities) collectResult(data, artifact.entities, returned);
  if (!overlay.event) answeredOver(store, overlay, returned);
  const types = new Set([...returned.values(), ...overlay.removed.values(), ...overlay.scoped].map((entity) => entity.typename));
  for (const inserted of overlay.inserts) types.add(inserted.type);
  const fields = [...entities].flatMap(([key, entity]) => {
    const result = returned.get(key);
    if (!result) return [entity];
    const beside = [...entity.fields].filter(([name]) => !result.fields.has(name));
    return beside.length ? [{ ...entity, fields: new Map(beside) }] : [];
  });
  if (types.size || fields.length) patched(store, types, fields);
  const written = new Set([...types, ...fields.map((entity) => entity.typename)]);
  if (!changes(overlay)) {
    if (pending) {
      store.overlays = store.overlays.filter((candidate) => candidate !== overlay);
      forget(store);
      rebuildTypenames(store);
      if (!store.overlays.length) deactivate(store);
      for (const later of covered) resettle(store, later);
      unblock(store, overlay);
      update(store);
    }
    return;
  }
  if (!pending) {
    // Only where the screen does not show the result's values yet.
    const typenames = new Map(store.typenames);
    // And of what it removes (an event's ID names a `Todo`: no object of the result says its key fields).
    for (const entity of [...entities.values(), ...overlay.removed.values(), ...overlay.scoped]) typenames.set(entity.typename, Object.keys(entity.keys));
    // The object whose list an insert goes into (an event's: no overlay pending before it names its type).
    for (const inserted of overlay.inserts) if (inserted.parentType) typenames.set(inserted.parentType.typename, inserted.parentType.keys);
    let shows = false;
    for (const view of deciding(store)) {
      for (const [key, data] of view.shown()) {
        if (!sameContext(store, overlay, key)) continue;
        const others = applicable(store, key);
        const variables = store.variables.get(key);
        const shapes = shapesOf(store, key, view);
        const alters = (under: readonly Overlay[]) => !equal(apply(data, merge([...under, overlay].sort(bySeq)), typenames, shapes, [], key, variables), apply(data, merge(under), typenames, shapes, [], key, variables));
        // Or where only a mutation still running covers it: what it shows is taken back if that fails (a row an event
        // removes that a running remove hides), and the server's word stays.
        if (alters(others) || (others.some((other) => !other.confirmed) && alters(others.filter((other) => other.confirmed)))) shows = true;
      }
    }
    // A key loading to replace what a view shows (`keepPrevious`), or a feed's later page on its
    // way, may answer with data from before: of the result's types, or of what `patch` writes.
    waiting = overlay.inserts.some((inserted) => inserted.event) ? coming(store, written) : [];
    if (!shows && !replacing(store, written).length && !waiting.length) return;
    activate(store);
    store.overlays.push(overlay);
    store.overlays.sort(bySeq);
  }
  overlay.settled = store.clock;
  overlay.wrote = now(store.client);
  rebuildTypenames(store);
  const shown = new Map<number, unknown>();
  for (const view of deciding(store)) for (const [key, data] of view.shown()) shown.set(key, data);
  for (const key of replacing(store, written)) if (!shown.has(key) && sameContext(store, overlay, key)) overlay.held.add(key);
  for (const [key, data] of shown) {
    // Asked in other values of the config's operation directives: the overlay is not theirs to hold.
    if (!sameContext(store, overlay, key)) continue;
    // As pending, the overlay applied to the key; whether it still has to, is the question.
    overlay.held.add(key);
    // The list an insert names is refetched, whatever it shows now.
    if (overlay.inserts.some((inserted) => listsPart().hasList(store, inserted, key, data))) overlay.lists.add(key);
    // One that shows what `remove` takes out other than in a list (a detail screen, a link) shows the same with the
    // overlay as without: the server says what it shows now (`Todo removed`).
    else if (overlay.removed.size && overlay.asks(key) && contains(data, overlay.removed, store.typenames)) overlay.lists.add(key);
    // An event's row waits on a response still coming in parts (`<Later>`) for the part with its list.
    else if (!waiting.includes(key) && !before(keyState(store, key), overlay) && agreesFor(store, overlay, key, data)) overlay.held.delete(key);
  }
  // Held as its list is: data without the part agrees with it, and must not let it go.
  for (const key of waiting) {
    overlay.held.add(key);
    overlay.lists.add(key);
  }
  if (overlay.removed.size) listsPart().leftByRemove(store, overlay, data, shown);
  if (!pending) shadow(store, overlay);
  for (const later of covered) resettle(store, later);
  if (pending) unblock(store, overlay);
  update(store);
  recheck(store, overlay, shown);
  letGoOfRemoved(store);
}

/**
 * A removal the server confirmed, with the confirmed overlays that write nothing but objects it removes (the insert that
 * showed the row, an optimistic value of it): where together they change nothing on any key they hold, with the
 * mutations still running and without them, they are let go, and the alias of the insert's temporary key with them.
 * What a screen that inserts and removes with `refetch: false` keeps does not grow with the rows it took away. Only
 * overlays that ask nothing again: an answer on its way lets them go by its data.
 */
function letGoOfRemoved(store: Store): void {
  // None asks a key it holds again (`refetch: false`), or has asked one: the answers let those go by their data.
  const quiet = (overlay: Overlay) => !overlay.asked.size && ![...overlay.held].some((key) => overlay.asks(key));
  const removals = store.overlays.filter((overlay) => overlay.confirmed && quiet(overlay) && (overlay.removed.size || overlay.scoped.length));
  if (!removals.length) return;
  let data: Map<number, unknown> | undefined;
  let dropped = false;
  for (const removal of removals) {
    const gone = new Set([...removal.removed.keys(), ...removal.scoped.map((each) => each.entity)]);
    const about = (overlay: Overlay) =>
      overlay !== removal && overlay.confirmed && overlay.held.size > 0 && quiet(overlay) && !overlay.removed.size && !overlay.scoped.length &&
      (overlay.inserts.length > 0 || overlay.entities.size > 0) &&
      overlay.inserts.every((inserted) => gone.has(inserted.entity)) && [...overlay.entities.keys()].every((key) => gone.has(key));
    const group = [removal, ...store.overlays.filter(about)];
    if (group.length < 2) continue;
    if (!data) {
      data = new Map();
      for (const view of store.views) for (const [key, value] of view.shown()) data.set(key, value);
      for (const record of store.retired) for (const [key, value] of record.data) if (!data.has(key)) data.set(key, value);
    }
    const unchanged = [...new Set(group.flatMap((overlay) => [...overlay.held]))].every((key) => {
      if (!data!.has(key)) return false;
      const value = data!.get(key);
      const without = (overlays: Overlay[]) => overlays.filter((overlay) => !group.includes(overlay));
      const all = applicable(store, key);
      const confirmed = applicable(store, key, undefined, true);
      return equal(patchWith(store, key, value, all), patchWith(store, key, value, without(all))) &&
        equal(patchWith(store, key, value, confirmed), patchWith(store, key, value, without(confirmed)));
    });
    if (!unchanged) continue;
    for (const overlay of group) overlay.held.clear();
    dropped = true;
  }
  // `update` drops the overlays that hold no key, and the aliases of the inserts among them.
  if (dropped) update(store);
}

/**
 * A mutation of a contest settled (answered or failed): the confirmed overlays of the contest
 * did not ask while it ran (a request before it answered settles nothing), so each that no
 * mutation of its fields keeps running any more is reviewed again, and asks what it has to.
 */
export function unblock(store: Store, overlay: Overlay): void {
  for (const other of store.overlays) {
    if (other !== overlay && other.confirmed && other.contested && overlaps(other, overlay) && !running(store, other)) recheck(store, other, new Map());
  }
}

/** The keys of queries that can contain one of the types whose response is still arriving in parts (`<Later>`). */
export function coming(store: Store, types: Iterable<string>): number[] {
  const named = new Set(types);
  const keys: number[] = [];
  for (const view of store.views) {
    if (!view.coming || !view.typenames?.some((typename) => named.has(typename))) continue;
    keys.push(...view.coming());
  }
  return keys;
}

/** The keys views load to show in place of what they show, of queries that can contain one of the types. */
function replacing(store: Store, types: ReadonlySet<string>): number[] {
  const keys: number[] = [];
  for (const view of store.views) {
    if (!view.replacing || !view.typenames?.some((typename) => types.has(typename))) continue;
    keys.push(...view.replacing());
  }
  return keys;
}

/**
 * Whether the row the result gives an insert (`next`, see `reconciled`) would leave the lists on screen
 * the value shows in: the result lacks a field they read (a document compiled before the list read it,
 * a server that left it out). Built as each view would build it, without showing anything.
 */
export function keepsValue(store: Store, overlay: Overlay, inserted: Inserted, next: Inserted): boolean {
  if (next === inserted) return false;
  const built = (candidate: Inserted) => {
    const probe: Inserted = { ...candidate, shown: undefined, missing: undefined };
    const merged = merge([{ ...overlay, inserts: [probe] }]);
    for (const view of store.views) {
      for (const [key, data] of view.shown()) {
        apply(data, merged, store.typenames, shapesOf(store, key, view), [], key, store.variables.get(key));
        if (probe.shown) return probe;
      }
    }
    return probe;
  };
  const after = built(next);
  // Not shown for another reason than a field (the list holds the server's row already, a read of it brought it): nothing to keep.
  if (after.shown || after.missing === undefined || !built(inserted).shown) return false;
  if (process.env.NODE_ENV !== 'production') {
    console.warn(`tactiql: the result of ${overlay.name} has no "${after.missing}" for the object it inserts, which its list reads: the row keeps the value's fields until the list, asked again, answers.`);
  }
  return true;
}

/** `base` with what `top` has, nested objects merged the same way. */
export function over(base: Record<string, unknown>, top: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [name, value] of Object.entries(top)) {
    // `in` first: the value may hold query data, whose development guard throws on fields it does not select.
    const under = name in base ? base[name] : undefined;
    out[name] = isObject(under) && isObject(value) ? over(under, value) : value;
  }
  return out;
}

/**
 * A result overlay that writes every field an older confirmed one writes, of the same
 * objects, leaves nothing of it to show: the older one goes, so a subscription's events
 * do not pile up overlays while a query shows their objects.
 */
function shadow(store: Store, overlay: Overlay): void {
  const kept = store.overlays.filter((older) => {
    if (older === overlay || !older.confirmed || older.seq > overlay.seq || older.removed.size || older.scoped.length || older.inserts.length) return true;
    for (const [key, entity] of older.entities) {
      const newer = overlay.entities.get(key);
      if (!newer || [...entity.fields.keys()].some((name) => !newer.fields.has(name))) return true;
    }
    return false;
  });
  if (kept.length !== store.overlays.length) {
    store.overlays = kept;
    rebuildTypenames(store);
  }
}

/**
 * Rule 5: a mutation's result is the server's state when it answered, and of mutations
 * that ran at the same time and write the same field of an object (contested), the results
 * do not say which order the server ran them in: a late answer of the earlier call may be
 * older than the later call's or newer. While they overlap, the field shows the last edit's
 * value (the later call's, optimistic or confirmed), whatever order they answer in: the
 * overlay of the earlier call loses the field to the later one's (one left with nothing to
 * show goes), and an earlier call's late answer does not flash over it. Only a request from
 * after them all tells what the server holds: once the last of them answered, the key is
 * asked again (rule 4; where the answers came in another order than the calls, even where a
 * result patched it in full: `reordered`), and data that agrees does not let the overlay go,
 * newer data does. Where nothing asks (`refetch: false`), the last edit's
 * result stays over the cache until the query's next answer. A subscription's event is not
 * one of them: it came after the server changed; where the answer of a mutation that ran when it
 * came says otherwise, the server is asked (see `answeredOver`).
 */
function outdate(store: Store, overlay: Overlay): void {
  if (!overlay.contested) return;
  let dropped = false;
  for (const other of store.overlays) {
    if (other === overlay || !other.confirmed || !other.contested) continue;
    const [loser, winner] = other.seq < overlay.seq ? [other, overlay] : [overlay, other];
    if (loser === overlay) winner.reordered = true;
    for (const [key, entity] of winner.entities) {
      const outdated = loser.entities.get(key);
      if (!outdated) continue;
      const fields = new Map([...outdated.fields].filter(([name]) => !entity.fields.has(name)));
      if (fields.size === outdated.fields.size) continue;
      if (fields.size) loser.entities.set(key, { ...outdated, fields });
      else loser.entities.delete(key);
    }
    if (loser !== overlay && !changes(loser)) dropped = true;
  }
  if (dropped) {
    store.overlays = store.overlays.filter((candidate) => candidate === overlay || !candidate.confirmed || changes(candidate));
    forget(store);
  }
}

/**
 * A mutation answered: the events that came while it ran (and `api.accept()`'s values then) may be older than its answer
 * (the server ran it after them) or newer (it ran first, and its answer was on its way), and the client cannot tell. Where
 * an event says what the answer says of a field, the event lets it go. Where it says otherwise, its value stays (no flash
 * of the other) and the keys it holds are asked once (`unsure`): the server says which is last. A remove that succeeded
 * takes the rows the events inserted of the objects it removes: the server holds them no more. What the events say of
 * anything else stays (a field the answer does not carry, a row they removed): a mutation that fails takes back only
 * what it showed.
 */
function answeredOver(store: Store, overlay: Overlay, returned: ReadonlyMap<string, Entity>): void {
  let dropped = false;
  const unsure: Overlay[] = [];
  const kept = new Set(store.overlays);
  for (const other of new Set([...store.overlays, ...store.heard])) {
    if (!other.event || other.seq < overlay.seq) continue;
    for (const [key, entity] of returned) {
      const older = other.entities.get(key);
      if (!older) continue;
      const fields = new Map([...older.fields].filter(([name, field]) => {
        if (!entity.fields.has(name)) return true;
        if (equal(entity.fields.get(name), field)) return false;
        if (!other.unsure) {
          unsure.push(other);
          // The request log: the mutation's answer asks, for the field the event said otherwise of.
          const why = overlay.why ?? currentReason();
          if (why) other.why = { ...why, cause: { ...(why.cause ?? { name: overlay.name }), rule: `an event said otherwise of ${entity.typename}.${name}` } };
        }
        other.unsure = true;
        return true;
      }));
      if (fields.size === older.fields.size) continue;
      if (fields.size) other.entities.set(key, { ...older, fields });
      else other.entities.delete(key);
    }
    if (overlay.removed.size && other.inserts.some((inserted) => overlay.removed.has(inserted.entity))) {
      other.inserts = other.inserts.filter((inserted) => !overlay.removed.has(inserted.entity));
      for (const key of overlay.removed.keys()) other.entities.delete(key);
    }
    if (!changes(other)) dropped = true;
  }
  if (dropped) {
    store.overlays = store.overlays.filter((candidate) => !candidate.event || changes(candidate));
    forget(store);
  }
  for (const other of unsure) {
    if (!kept.has(other) && changes(other)) keep(store, other);
    resettle(store, other);
  }
  heardOut(store);
}

/** An event no overlay kept, as the cache showed it already: kept now, over every key on screen, as its value is in question. */
function keep(store: Store, overlay: Overlay): void {
  activate(store);
  store.overlays.push(overlay);
  store.overlays.sort(bySeq);
  overlay.settled = store.clock;
  overlay.wrote = now(store.client);
  rebuildTypenames(store);
  for (const view of deciding(store)) for (const [key] of view.shown()) if (sameContext(store, overlay, key)) overlay.held.add(key);
  update(store);
}

/** Lets go of the events no mutation from before them still runs for. */
export function heardOut(store: Store): void {
  if (store.heard.length) store.heard = store.heard.filter((heard) => [...store.calls].some((seq) => seq < heard.seq));
}

/** Whether a mutation that writes a field the overlay writes is still running. */
export const running = (store: Store, overlay: Overlay): boolean => store.overlays.some((other) => !other.confirmed && other !== overlay && overlaps(other, overlay));

/** The confirmed later overlays that kept covering this one's fields, or the rows it inserts or removes, while it ran. */
export const coveredBy = (store: Store, overlay: Overlay): Overlay[] =>
  store.overlays.filter((other) => other.seq > overlay.seq && other.confirmed && (overlaps(overlay, other) || showsHidden(overlay, other)));

/**
 * An earlier mutation that a confirmed overlay covered settled: what the server holds
 * now depends on the order it ran both in, so the overlay needs data from after this,
 * as if its own mutation had just settled.
 */
export function resettle(store: Store, overlay: Overlay): void {
  if (!store.overlays.includes(overlay)) return;
  overlay.settled = store.clock;
  overlay.wrote = now(store.client);
  overlay.later.clear();
  overlay.asked.clear();
  recheck(store, overlay, new Map());
}

/**
 * Reviews the keys an overlay holds once the refetches the cache asks for went out (in
 * a microtask): after them, a key with nothing on its way would not get newer data
 * (rule 4). Keys no view shows any more are let go (rule 3).
 */
function recheck(store: Store, overlay: Overlay, shown: ReadonlyMap<number, unknown>): void {
  setTimeout(() => {
    if (!store.overlays.includes(overlay)) return;
    const now = new Map(shown);
    for (const view of store.views) for (const [key, data] of view.shown()) now.set(key, data);
    for (const key of [...overlay.held]) if (now.has(key)) review(store, key, now.get(key));
    sweep(store);
  }, 0);
}
