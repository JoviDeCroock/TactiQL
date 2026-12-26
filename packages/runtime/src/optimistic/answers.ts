/**
 * Views and requests: what a view received for a key, which request an answer from the network
 * answers, and how new its data is.
 */
import type { Client, Operation, OperationResult } from '@urql/core';
import type { OperationArtifact } from '../index.ts';
import { dropRetired } from '../views.ts';
import { passedTick } from '../ledger.ts';
import type { Verdict } from '../refetch-rule.ts';
import { review } from './review.ts';
import { checkSoon, keyState } from './staleness.ts';
import { isObject } from './entities.ts';
import { stampOfSent, storeOf, stores } from './operations.ts';
import type { KeyState, Sent, Stamp, Store } from './model.ts';

declare const process: { env: { NODE_ENV?: string } };

/** What a view received for a key: a result of urql's (only `stale`, `error`, `data` and the operation matter). */
export interface Received {
  data?: unknown;
  error?: unknown;
  stale?: boolean | undefined;
  operation?: Operation | undefined;
}

/**
 * A view received a result (not every one: a render can skip some). The result's
 * stamp says which request it answers; confirmed overlays the key holds are reviewed.
 */
export function received(client: Client, key: number, result: Received): void {
  // A query's first result comes before its view registers: the store is made here.
  const store = storeOf(client);
  fresh(store, key, result);
  if (result.operation) store.policies.set(key, result.operation.context?.requestPolicy);
  if (store.patchedAt.size || store.fieldsPatchedAt.size) checkSoon(store);
  if (!store?.overlays.length || result.stale) return;
  const state = keyState(store, key);
  const stamp = result.operation?.context.tactiqlStamp as Stamp | undefined;
  let at = -1;
  const hit = (result.operation?.context.meta as { cacheOutcome?: string } | undefined)?.cacheOutcome === 'hit';
  if (hit) {
    // The cache answered, not the network: its data is as new as the latest answer from
    // the network that reached it (a binding that subscribes late, or again, gets one; a
    // normalized cache answers queries again from its own data after a mutation), and
    // the answers it got that the view did not see are seen now.
    for (const answer of state.inCache.splice(0)) {
      if (answer < 0) state.unknown = false;
      else {
        state.pending.delete(answer);
        state.cached = Math.max(state.cached, answer);
      }
    }
    at = state.cached;
  } else if (stamp?.run === store.run) {
    // A cache answers some requests while they are being sent, before they pass the
    // exchanges' listener: numbered here, as they are answered.
    if (stamp.at < 0) stamp.at = ++store.clock;
    // Graphcache hands out an answer with the latest operation it saw for the key: when that
    // one's request is still on its way, the answer is another request's, the oldest one.
    const sent = result.operation?.context.tactiqlSent as Sent | undefined;
    const delivered = answeredBy(store, state, result);
    // Else: the answer `answered` counted when it reached the cache, now shown; or another one,
    // which is not the answer of a request whose answer reached the cache already.
    const known = typeof result.data === 'object' && result.data !== null ? answeredWith.get(result.data) : undefined;
    at = delivered.length
      ? delivered[0]!
      : known !== undefined && state.pending.has(known)
      ? known
      : sent && sent.at >= 0 && !sent.settled
      ? oldestBut(state, stamp.at, state.inCache)
      : requestOf(state, stamp.at, state.inCache);
    state.pending.delete(at);
    seen(state, at);
    // The others whose response had come when the client delivered it were answered before it.
    for (const other of delivered) {
      state.pending.delete(other);
      seen(state, other);
    }
    // Older answers that reached the cache without the view (see `answered`) are not on
    // their way any more: the view shows a newer one, which replaced them in the cache.
    for (const answer of [...state.inCache]) {
      if (answer >= at) continue;
      seen(state, answer);
      if (answer < 0) state.unknown = false;
      else state.pending.delete(answer);
    }
    if (!result.error && result.data != null) state.cached = Math.max(state.cached, at);
  } else {
    // From before this run of overlays, or sent past the client's methods: from before.
    state.unknown = false;
    seen(state, -1);
  }
  // urql drops a request for a key that is in flight already: one asked for again may
  // have been swallowed by the request that answered now, and is asked for once more.
  // An answer of the cache swallowed nothing.
  if (!hit) store.reexecuting.delete(key);
  // A failed request keeps the overlays: a value the server confirmed beats an older one.
  if (result.error || result.data == null) return;
  state.answer = at;
  for (const overlay of store.overlays) {
    if (overlay.confirmed && overlay.held.has(key) && at > overlay.settled) overlay.later.set(key, (overlay.later.get(key) ?? 0) + 1);
  }
  review(store, key, result.data);
}

/**
 * The answer to a request the bindings sent themselves (a refetch, or a key asked
 * again) came in. The view may not have seen it: Preact's and React's urql hooks
 * subscribe after the render commits, and until then nothing on screen listens to the
 * key. The cache has its data, which the view gets once it subscribes: only then does
 * the request count as answered, so the overlay stays over the data on screen until
 * the view shows what the cache now has.
 */
export function answered(client: Client, key: number, result: Received): void {
  const store = storeOf(client);
  fresh(store, key, result);
  if (!store?.overlays.length || result.stale || result.error || result.data == null) return;
  if ((result.operation?.context.meta as { cacheOutcome?: string } | undefined)?.cacheOutcome === 'hit') return;
  const stamp = result.operation?.context.tactiqlStamp as Stamp | undefined;
  const state = keyState(store, key);
  const delivered = answeredBy(store, state, result);
  const at = delivered.length ? delivered[0]! : stamp?.run === store.run && stamp.at >= 0 ? requestOf(state, stamp.at, state.inCache) : -1;
  state.inCache.push(...(delivered.length ? delivered : [at]).filter((one) => one < 0 || !state.inCache.includes(one)));
  if (at >= 0 && typeof result.data === 'object' && result.data !== null) answeredWith.set(result.data, at);
}

/** The request `answered` counted an answer for, by the answer's data: the view gets that data when it shows it. */
const answeredWith = new WeakMap<object, number>();

/**
 * The requests of `pending` whose response had come when the client delivered the result
 * (see `instrument`), oldest first: the result is the answer of the oldest, and the others
 * were answered before it. One answer counts for one request: two answers a normalized
 * cache (Graphcache) hands out under the same operation, each the response of another
 * request, count for those two. Empty when the client did not deliver it (or before the
 * first patch, when requests are not followed to the network): the operation's stamp says.
 */
function answeredBy(store: Store, state: KeyState, result: Received): number[] {
  const sents = result.operation && store.delivered.get(result as OperationResult);
  if (!sents?.length) return [];
  const ats: number[] = [];
  for (const sent of sents) {
    const stamp = stampOfSent.get(sent);
    if (stamp?.run === store.run && state.pending.has(stamp.at)) ats.push(stamp.at);
  }
  return ats.sort((a, b) => a - b);
}

/**
 * A view now shows the results it held back (see `View.holds`): the overlays of their keys
 * are reviewed against them.
 */
export function displayed(client: Client, shown: Iterable<readonly [key: number, data: unknown]>): void {
  const store = stores.get(client);
  if (!store?.overlays.length) return;
  for (const [key, data] of shown) review(store, key, data);
}

/** A result fetched outside any view (a preload): as new as when its request went to the network. */
export function fetched(client: Client, key: number, result: Received): void {
  const store = storeOf(client);
  fresh(store, key, result);
}

export function unwire(store: Store, key: number, sent: Sent): void {
  const wire = store.wire.get(key);
  wire?.delete(sent);
  if (wire && !wire.size) store.wire.delete(key);
}

/**
 * Data from the network is as new as the tick its request went out at (see `mounted`);
 * a cache's answer, or one of a request sent before the first patch, is not counted.
 * Also remembers the variables of each key, which inserts compare their lists with.
 */
function fresh(store: Store, key: number, result: Received): void {
  const operation = result.operation;
  if (operation) store.variables.set(key, { variables: operation.variables as Record<string, unknown> | undefined, document: operation.query });
  let sent = operation?.context?.tactiqlSent as Sent | undefined;
  const hit = (operation?.context?.meta as { cacheOutcome?: string } | undefined)?.cacheOutcome === 'hit';
  // The cache's own answer is what a view that left kept of the key (see `refreshStale`); one from the network is newer.
  if (hit) return;
  if (result.data != null && !result.stale && store.retired.size) dropRetired(store, key);
  // The requests whose response had come when the client delivered the result (see `instrument`),
  // else those that have now (an answer Graphcache says is `stale`, one it asks again, included):
  // off the wire.
  const answers = store.delivered.get(result as OperationResult) ?? [...(store.wire.get(key) ?? [])].filter((candidate) => candidate.settled);
  for (const answer of answers) unwire(store, key, answer);
  if (result.stale || result.error || result.data == null) return;
  // With `afterCacheExchange()`, which sees each answer with the operation that was sent: as
  // new as the request whose answer the cache holds (a tick of the same clock as the patches').
  const passed = passedTick(store.client, key);
  if (passed !== undefined) {
    store.freshAt.set(key, Math.max(store.freshAt.get(key) ?? -1, passed));
    if (process.env.NODE_ENV !== 'production') checkStable(store, key, result.data, passed);
    return;
  }
  // Without it, a normalized cache (Graphcache) hands an answer out with the latest operation
  // it saw for the key, which may not be the one whose response it is: one that never went to
  // the network, or one still on its way (sent after a patch the answer predates). The answer
  // is then counted for the oldest request of the key whose response had come when the client
  // delivered it, and for none when none had. An operation whose own response came answers for
  // itself, on the wire or not.
  if (sent && !(sent.settled && sent.at >= 0) && !answers.includes(sent)) sent = answers.length ? answers.reduce((a, b) => (b.at < a.at ? b : a)) : sent.at < 0 ? sent : undefined;
  if (!sent || sent.at < 0) return;
  store.freshAt.set(key, Math.max(store.freshAt.get(key) ?? -1, sent.at));
  if (process.env.NODE_ENV !== 'production') checkStable(store, key, result.data, sent.at);
}

/** What a query's `stableUnder` left alone, for the development check of its next answer (see `checkStable`). */
export interface StableCheck {
  /** The query, and the mutation it was left alone after. */
  readonly query: string | undefined;
  readonly mutation: string;
  /** Per item type, the fields named in `stableUnder` that the mutation changed. */
  readonly fields: ReadonlyMap<string, readonly string[]>;
  /** Per item type, its key fields, as the mutation's result has them: how its items are told apart. */
  readonly keys: ReadonlyMap<string, readonly string[]>;
  /** Per item type, the keys of its items in each list of the query's data, in order, as the list showed them. */
  readonly lists: ReadonlyMap<string, readonly string[][]>;
  /** The tick of the patch: an answer to a request sent after it says what the server's list is now. */
  readonly at: number;
}

/**
 * Development: a query left alone by its `stableUnder` after a mutation that changed a field it
 * names (`Verdict.stable`) expects its list's next answer to hold the same items in the same
 * order. A later decision that asks the key again (another mutation) drops the expectation:
 * that answer can differ for its own reason.
 */
export function expectStable(store: Store, key: number, artifact: OperationArtifact, query: string | undefined, verdict: Verdict, shown: unknown): void {
  if (verdict.ask) {
    store.stableChecks.delete(key);
    return;
  }
  if (!verdict.stable?.size) return;
  const before = store.stableChecks.get(key);
  const mutation = artifact.name;
  const fields = new Map(before?.fields);
  const keys = new Map(before?.keys);
  for (const [type, names] of verdict.stable) {
    fields.set(type, [...new Set([...(fields.get(type) ?? []), ...names])].sort());
    keys.set(type, artifact.entities?.[type]?.keys ?? keys.get(type) ?? []);
  }
  const lists = new Map([...fields.keys()].map((type) => [type, listsOfType(shown, type, keys.get(type)!)] as const));
  store.stableChecks.set(key, { query, mutation: before && before.mutation !== mutation ? `${before.mutation}, ${mutation}` : mutation, fields, keys, lists, at: store.tick });
}

/**
 * Development: the first answer from the network to a request sent after the patch a query's
 * `stableUnder` left it alone for (see `expectStable`). Lists of the item type with other items,
 * or in another order, than the list showed say that a field the declaration names moves items:
 * said once, naming the fields the mutation changed.
 */
function checkStable(store: Store, key: number, data: unknown, at: number): void {
  const check = store.stableChecks.get(key);
  if (!check || at < check.at) return;
  store.stableChecks.delete(key);
  for (const [type, fields] of check.fields) {
    const before = check.lists.get(type) ?? [];
    const now = listsOfType(data, type, check.keys.get(type) ?? []);
    if (now.length === before.length && now.every((list, index) => list.join(' ') === before[index]!.join(' '))) continue;
    const show = (lists: readonly string[][]) => lists.map((list) => `[${list.join(', ')}]`).join(' ');
    console.warn(
      `tactiql: ${check.query ?? 'a query'} declares stableUnder naming ${fields.map((field) => `${type}.${field}`).join(', ')}, and was left alone after ` +
        `${check.mutation} changed ${fields.length > 1 ? 'them' : 'it'} on items its list holds. Its next answer has its list of ${type} with other items or ` +
        `in another order (${show(before)} then, ${show(now)} now): unless something else changed the list meanwhile, its filter or order depends on ` +
        `${fields.join(' or ')}. Take ${fields.length > 1 ? 'them' : 'it'} out of stableUnder.`,
    );
  }
}

/** The keys of the items of a type in each list of data that holds one, depth first, by its key fields (`t1`). */
function listsOfType(data: unknown, type: string, keys: readonly string[]): string[][] {
  const found: string[][] = [];
  const search = (value: unknown, depth: number): void => {
    if (depth > 64) return;
    if (Array.isArray(value)) {
      const items = value.filter((item) => isObject(item) && item.__typename === type);
      if (items.length) found.push(items.map((item) => keys.map((name) => String((item as Record<string, unknown>)[name])).join(' ')));
      for (const item of value) search(item, depth + 1);
      return;
    }
    if (!isObject(value)) return;
    for (const [name, child] of Object.entries(value)) if (name !== '__typename') search(child, depth + 1);
  };
  search(data, 0);
  return found;
}

/**
 * The request an answer from the network for a key answers, given the stamp of the
 * operation its result carries. A normalized cache (Graphcache) gives the answer the
 * latest operation it saw for the key, which may be one it meant to answer from its own
 * data and never sent: the answer is then counted for the oldest request on its way,
 * the one least likely to let an overlay go. One answer counts for one request: not for
 * one whose answer was counted already (`answered`, the cache has it), while another
 * request is on its way.
 */
function requestOf(state: KeyState, at: number, counted: readonly number[] = []): number {
  if (state.pending.has(at) && !counted.includes(at)) return at;
  let oldest: number | undefined;
  for (const pending of state.pending) if (pending < at && !counted.includes(pending) && (oldest === undefined || pending < oldest)) oldest = pending;
  if (oldest !== undefined) return oldest;
  if (state.pending.has(at)) return at;
  oldest = at;
  for (const pending of state.pending) if (pending < oldest) oldest = pending;
  return oldest;
}

/**
 * The oldest request on its way for the key other than `at`, or -1 (from before) when there
 * is none; one whose answer was counted already only when no other is on its way.
 */
function oldestBut(state: KeyState, at: number, counted: readonly number[] = []): number {
  let oldest = -1;
  for (const pending of state.pending) if (pending !== at && !counted.includes(pending) && (oldest < 0 || pending < oldest)) oldest = pending;
  if (oldest >= 0) return oldest;
  for (const pending of state.pending) if (pending !== at && (oldest < 0 || pending < oldest)) oldest = pending;
  return oldest;
}

/** The view received an answer itself: it no longer waits in the cache. */
function seen(state: KeyState, answer: number): void {
  const index = state.inCache.indexOf(answer);
  if (index >= 0) state.inCache.splice(index, 1);
}
