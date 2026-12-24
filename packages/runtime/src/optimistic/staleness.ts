/**
 * Views and requests: which mounted views show a key, whether a key's data is older than the latest
 * patch of its types, and the stamping of query operations while overlays exist.
 */
import { type Client, makeOperation, type Operation, type OperationResult } from '@urql/core';
import { because, currentReason, listen, tagOf } from '../reasons.ts';
import { dropRetired, retiredOf, type View } from '../views.ts';
import { onSuperseded, passedTick, stamp } from '../ledger.ts';
import { decide, decideChanged, hasPlaces, type Places, type Result } from '../refetch-rule.ts';
import { warnUnmatched } from './warnings.ts';
import { listsPart } from './mutations.ts';
import { review, sweep } from './review.ts';
import { type Received, unwire } from './answers.ts';
import { equal, isRoot } from './patching.ts';
import { isObject } from './entities.ts';
import { instrument, release, storeOf, stores } from './operations.ts';
import { type Entity, HISTORY, type KeyState, type Overlay, type Sent, type Stamp, type Store } from './model.ts';

declare const process: { env: { NODE_ENV?: string } };

// ---------------------------------------------------------------------------
// Views and requests
// ---------------------------------------------------------------------------

/**
 * The staleness rule: a query or feed page that a view starts to show with data from a
 * request sent before the latest patch of one of its types (a mutation's result, an
 * event, `refetch`) asks the network for it once, unless its request policy is
 * `cache-only`. Data counts as new by when its request went to the network (`Sent`), not
 * by when it arrived: a preload sent before a patch is older than it, and so is data a
 * cache, Graphcache or server rendering's restored state answered with. Data that agrees
 * with an overlay when it lets go (`review`) is as new as the overlay. A key is checked
 * once per mount of the view that shows it: when it is first shown and not loading; a
 * key that is shown while a patch happens is left to the overlays. It counts as checked
 * only once its request was sent (a feed that is not active yet cannot), and only an
 * answer from the network makes it new, so a request that fails leaves it to be asked
 * again on the next mount.
 */
export function mounted(client: Client): void {
  // The registry (views.ts `watch`) holds the view, and what it decided for it.
  const store = storeOf(client);
  if (process.env.NODE_ENV !== 'production' && store.unchecked) {
    const waiting = store.unchecked;
    store.unchecked = undefined;
    // Once every view of the commit that mounted this one registered.
    setTimeout(() => {
      for (const overlay of waiting) if (store.overlays.includes(overlay)) warnUnmatched(store, overlay);
    }, 0);
  }
  if (store.patchedAt.size || store.fieldsPatchedAt.size || store.retired.size) checkSoon(store);
}

/** A view left (views.ts `watch` retired it): a view that goes away and comes straight back (a remount) keeps its overlays. */
export function left(client: Client): void {
  const store = stores.get(client);
  if (store?.overlays.length) setTimeout(() => sweep(store), 0);
}

/**
 * Whether the data a result of this key brought (recorded by `fetched`) is older than the
 * latest patch of a type its query can contain: the staleness rule, for a caller that is no view.
 */
export function outdated(client: Client, key: number, typenames: readonly string[] | undefined, data: unknown, places?: Places): boolean {
  const store = stores.get(client);
  return !!store && stale(store, key, typenames, data, places);
}

/**
 * The ledger tick of the client's latest patch (0 before any): a first load compares it
 * before and after its request (see `awaitResult` and the hooks' first load in bindings.ts),
 * and a request on its way sent after it is as new as the patch (`api.fetch`).
 */
export function patches(client: Client): number {
  return stores.get(client)?.tick ?? 0;
}

/**
 * Whether a key's data is older than the latest patch of a type its query can contain (a
 * mutation's result, `remove`, `insert`, `refetch: ['Type']`, an event), or of a field of
 * `patch` its data shows: a patch that writes `Ticket.commentCount` makes older the data that
 * shows a ticket's `commentCount`, not every query of tickets.
 *
 * With `afterCacheExchange()`, data is as new as the answer the cache holds for the key too: a
 * view that starts to show the data of a render before that answer came (urql's hook subscribes
 * again as it commits, and the answer came between) reads the cache's answer as it subscribes.
 */
function stale(store: Store, key: number, typenames: readonly string[] | undefined, data: unknown, places?: Places): boolean {
  const fresh = Math.max(store.freshAt.get(key) ?? -1, passedTick(store.client, key) ?? -1);
  if (typenames?.some((typename) => (store.patchedAt.get(typename) ?? -1) > fresh) && !ruleLeavesAlone(store, key, typenames, data, fresh, places)) return true;
  for (const written of store.fieldsPatchedAt.values()) {
    if (written.tick <= fresh) continue;
    if (written.root ? isObject(data) && written.field in data : showsField(data, written.typename, written.field)) return true;
  }
  return false;
}

/**
 * Whether every patch of the query's types since its data came is a mutation's result the
 * refetch rule leaves it alone for, with data that shows the result's values already: a
 * view that mounted after it settled (a row a render made again, one that suspended) is
 * as new as a mounted one the rule left alone. Which needs the query's places.
 */
function ruleLeavesAlone(store: Store, key: number, typenames: readonly string[], data: unknown, fresh: number, places: Places | undefined): boolean {
  if (!places || !hasPlaces(places) || fresh < store.historyFrom) return false;
  for (const patch of store.history) {
    if (patch.tick <= fresh || !typenames.some((typename) => patch.types.has(typename))) continue;
    const rule = patch.rule;
    if (!rule) return false;
    const verdict = rule.changed
      ? decideChanged(rule.result, places, typenames, data, rule.changed, (insertion) => listsPart().hasList(store, rule.inserts[rule.changed!.inserts.indexOf(insertion)]!, key, data), rule.raw)
      : decide(rule.result, places, typenames, data);
    if (verdict.ask || !showsResult(rule.result, data)) return false;
  }
  return true;
}

/** Whether data shows the values the result carries wherever it shows its objects' fields (links aside: their objects are walked to). */
function showsResult(result: Result, data: unknown): boolean {
  if (Array.isArray(data)) return data.every((item) => showsResult(result, item));
  if (!isObject(data)) return true;
  const object = result.objects.get(result.keyOf(data) ?? '');
  if (object) {
    for (const [name, value] of object.fields) {
      if (name in data && (typeof value !== 'object' || value === null) && !equal(data[name], value)) return false;
    }
  }
  return Object.values(data).every((value) => showsResult(result, value));
}

/** Whether data has an object of the type with the field (its response key: a patch writes fields without arguments). */
function showsField(data: unknown, typename: string, field: string): boolean {
  if (Array.isArray(data)) return data.some((item) => showsField(item, typename, field));
  if (!isObject(data)) return false;
  if (data.__typename === typename && field in data) return true;
  return Object.values(data).some((value) => showsField(value, typename, field));
}

/** Checks the keys of every mounted view once the current task is done (see `watch`). */
export function checkSoon(store: Store): void {
  if (store.checking) return;
  store.checking = true;
  setTimeout(() => {
    store.checking = false;
    for (const view of [...store.views]) refreshStale(store, view);
  }, 0);
}

function refreshStale(store: Store, view: View): void {
  const decided = store.decided.get(view);
  if (!decided) return;
  for (const [key, data] of view.shown()) {
    if (decided.has(key) || view.loading(key)) continue;
    // A view that left showed the key: the view that shows it now takes over what the rule decided for it.
    const record = store.retired.size ? retiredOf(store, key) : undefined;
    if (record) {
      dropRetired(store, key);
      if (record.decided.has(key)) {
        decided.add(key);
        continue;
      }
    }
    if (!stale(store, key, view.typenames, data, view.stableUnder ? undefined : view.places) || store.policies.get(key) === 'cache-only' || view.reexecute(key)) decided.add(key);
  }
}

/**
 * A patch of these types, and of these fields of `patch`: cached results of queries that can
 * contain the types, or that show the fields, are older now.
 */
export function patched(store: Store, types: Iterable<string>, fields: Iterable<Entity> = []): void {
  // What views show now is left to the overlays, unless it was stale already.
  for (const [view, decided] of store.decided) {
    for (const [key, data] of view.shown()) if (!decided.has(key) && !stale(store, key, view.typenames, data, view.stableUnder ? undefined : view.places)) decided.add(key);
  }
  for (const record of store.retired) {
    for (const [key, data] of record.shown()) if (!record.decided.has(key) && !stale(store, key, record.typenames, data, record.stableUnder ? undefined : record.places)) record.decided.add(key);
  }
  const tick = (store.tick = stamp(store.client));
  const named = new Set(types);
  for (const type of named) store.patchedAt.set(type, tick);
  if (named.size) {
    store.history.push({ tick, types: named });
    if (store.history.length > HISTORY) store.historyFrom = store.history.shift()!.tick;
  }
  for (const entity of fields) {
    for (const field of entity.fields.keys()) {
      const name = `${entity.typename}.${field}`;
      const written = store.fieldsPatchedAt.get(name);
      if (written) written.tick = tick;
      else store.fieldsPatchedAt.set(name, { typename: entity.typename, field, root: isRoot(entity), tick });
    }
  }
  track(store);
}

/** From the first mutation or patch on, query operations carry when they went to the network (see `mark`). */
export function track(store: Store): void {
  if (store.tracking) return;
  store.tracking = true;
  instrument(store);
  listen(store.client, {
    result: (result) => emptyAnswer(store, result),
    // What the cache sends and what the network answers, below the cache (`afterCacheExchange()`).
    forwarded: (operation) => void store.forwardedAt.set(operation.key, store.begun),
    answered: (result) => {
      const key = result.operation.key;
      if (result.hasNext) return;
      const at = store.forwardedAt.get(key);
      store.forwardedAt.delete(key);
      // A request sent before the store tracked went before every mutation counted here.
      if ((result.data != null || result.error) && (store.mutations > 0 || (at ?? 0) < store.begun)) store.across.add(key);
      else store.across.delete(key);
    },
  });
}

/**
 * Graphcache (9.0.3) answers a query whose request went to the network while a mutation
 * that returns an object ran, and whose response came after that mutation's, with
 * `data: null`, no error and `cacheOutcome: 'miss'`, when it had another query of the same
 * field (another page size) already: the response's data is not in its cache, and it does
 * not ask again. The same for a request sent before the mutation started and answered after
 * it (a feed's next page asked, then an insert): the network's answer had data, the cache
 * hands out none (`across`). Such an answer is not one: the query is asked again once, from the
 * network, when no mutation runs any more (tagged `stale`, cause `empty`). Bindings that
 * see it meanwhile treat it as no answer (see `reasking`).
 */
function emptyAnswer(store: Store, result: OperationResult): void {
  const operation = result.operation;
  // A `cache-only` read of the same request (see `readCached`) answers nothing of its request.
  if (operation.kind !== 'query' || result.stale || operation.context.requestPolicy === 'cache-only') return;
  const key = operation.key;
  if (result.data != null || result.error) {
    store.during.delete(key);
    store.across.delete(key);
    store.reasked.delete(key);
    return;
  }
  // The answer to the request asked again is empty too: that is the answer.
  if (store.reasked.get(key) === 'sent') {
    store.reasked.delete(key);
    unanswered.delete(operation);
    return;
  }
  // Each reader of the request sees the answer pass (another source of the same request).
  if (store.reasked.get(key) === 'waiting') return void unanswered.add(operation);
  // Sent while a mutation ran, or on its way across one with an answer that had data (a page
  // asked before an insert, answered after it): the cache dropped what the network said.
  if (!store.during.delete(key) && !store.across.delete(key)) return;
  unanswered.add(operation);
  store.reasked.set(key, 'waiting');
  const ask = () => {
    // An answer with data came meanwhile (the cache asked again by itself).
    if (store.reasked.get(key) !== 'waiting') return;
    store.reasked.set(key, 'sent');
    const tag = tagOf(operation);
    because({ reason: 'stale', cause: { name: 'empty' }, after: tag?.id, page: tag?.page }, () =>
      store.client.reexecuteOperation(makeOperation('query', operation, { ...operation.context, requestPolicy: 'network-only' })));
  };
  if (store.mutations) store.idle.push(ask);
  else setTimeout(ask, 0);
}

/**
 * The operations of empty answers asked again (see `emptyAnswer`): urql's hook hands out a
 * copy of each result, with the same operation.
 */
const unanswered = new WeakSet<Operation>();

/**
 * Whether an answer without data or an error is asked again (see `emptyAnswer`): it is not
 * the query's answer, and a reader waits for the next one as for a stale result. It is known
 * before any reader sees it (the client's listeners see a result first, see reasons.ts).
 */
export function reasking(result: Received): boolean {
  return !!result.operation && result.data == null && !result.error && unanswered.has(result.operation);
}

/** The mounted views whose queries can contain one of the types: requested again from the network. */
export function refetchTypes(store: Store, types: readonly string[], why = currentReason(), overlay?: Overlay): void {
  // A view that left and holds a type named is let go: its next mount asks.
  for (const record of [...store.retired]) if (record.typenames?.some((typename) => types.includes(typename))) store.retired.delete(record);
  if (!types.length) return;
  patched(store, types);
  for (const view of [...store.views]) {
    const named = view.typenames?.filter((typename) => types.includes(typename));
    if (!named?.length) continue;
    // The request log's `cause.rule`: what `tactiql print` says of the query.
    const tagged = why?.cause ? { ...why, cause: { ...why.cause, types: named, rule: refetchNames(types, named) } } : undefined;
    for (const [key] of view.shown()) {
      if (overlay?.inserts.length && listsPart().follows(overlay, key)) continue;
      // Asked again: the cache holds its result once more.
      store.dropped.delete(key);
      if (tagged) because(tagged, () => view.reexecute(key));
      else view.reexecute(key);
    }
  }
}

const typesText = (types: readonly string[]) => `[${types.map((type) => `'${type}'`).join(', ')}]`;

/** Why a call's `refetch` asks a query (`refetch: ['Ticket'] names Ticket`), in `tactiql print`'s words. */
const refetchNames = (types: readonly string[], named: readonly string[]) => `refetch: ${typesText(types)} names ${named.join(', ')}`;

/** Why a call's `refetch` leaves alone a query the cache would have asked, in `tactiql print`'s words. */
export const leftAlone = (refetch: false | readonly string[]) =>
  refetch === false ? 'refetch: false' : refetch.length ? `it holds none of the types refetch: ${typesText(refetch)} names` : 'refetch: [] names no type';

export const keyState = (store: Store, key: number): KeyState => {
  let state = store.keys.get(key);
  if (!state) store.keys.set(key, (state = { pending: new Set(), unknown: false, answer: -1, cached: -1, inCache: [] }));
  return state;
};

/** The policies that send a request to the network whatever the cache has. */
const NETWORK = new Set(['network-only', 'cache-and-network']);

/**
 * Starts stamping query operations and numbering them as they reach the exchanges.
 * The client's two entry points for operations are wrapped while overlays exist (see
 * `instrument`); the exchanges see the same operations with one more context field.
 */
export function activate(store: Store): void {
  if (store.stop) return;
  const { client } = store;
  const run = ++store.run;
  // What may still be on its way from before: the views know whether they are waiting.
  for (const view of store.views) {
    for (const [key] of view.shown()) if (view.loading(key)) keyState(store, key).unknown = true;
  }
  store.stamping = run;
  instrument(store);

  let talkback: ((signal: number) => void) | undefined;
  let ended = false;
  const source = client.operations$ as unknown as (sink: (signal: 0 | { tag: 0 | 1; 0: unknown }) => void) => void;
  source((signal) => {
    if (signal === 0) ended = true;
    else if (signal.tag === 0) (talkback = signal[0] as (signal: number) => void)(0);
    else if (!ended) {
      passed(store, run, signal[0] as Operation);
      talkback?.(0);
    }
  });
  // An answer `afterCacheExchange()` drops (an answer to a later request of its key passed
  // already) shows nowhere: its request is not on its way any more, and what it held is reviewed.
  const unheard = onSuperseded(client, (operation) => {
    const stamp = operation.context.tactiqlStamp as Stamp | undefined;
    const sent = operation.context.tactiqlSent as Sent | undefined;
    if (sent) unwire(store, operation.key, sent);
    if (stamp?.run !== run || !store.keys.get(operation.key)?.pending.delete(stamp.at)) return;
    queueMicrotask(() => {
      for (const view of store.views) for (const [key, data] of view.shown()) if (key === operation.key) review(store, key, data);
    });
  });
  store.stop = () => {
    store.stamping = undefined;
    unheard();
    if (!ended) {
      ended = true;
      talkback?.(1);
    }
  };
}

/** An operation reached the exchanges while the store is active (run `run`). */
function passed(store: Store, run: number, operation: Operation): void {
  // A teardown says nothing: a binding that subscribes again can still get the answer
  // of a request that was in flight.
  if (operation.kind !== 'query') return;
  const stamp = operation.context.tactiqlStamp as Stamp | undefined;
  const network = NETWORK.has(operation.context.requestPolicy);
  if (stamp?.run === run) {
    // Numbered every time it is sent: urql sends an operation again when it is subscribed to again.
    stamp.at = ++store.clock;
    if (network) keyState(store, operation.key).pending.add(stamp.at);
  } else if (network) {
    // Not stamped by this run (code that kept an operation from before, or a stamp of an
    // earlier run that was sent only now): it cannot be ordered, so it counts as from before.
    keyState(store, operation.key).unknown = true;
  }
  // A request for a key asked again went to the network: newer data is on its way, the
  // ask is spent. A normalized cache (Graphcache) runs a query again from its own data
  // after a mutation, without the network: that brings nothing newer.
  if (!network) return;
  for (const overlay of store.reexecuting.get(operation.key) ?? []) overlay.asked.add(operation.key);
  store.reexecuting.delete(operation.key);
}

export function deactivate(store: Store): void {
  store.stop?.();
  store.stop = undefined;
  release(store);
  store.keys = new Map();
  store.shapes = new Map();
  store.reexecuting.clear();
}
