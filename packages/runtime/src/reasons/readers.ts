/**
 * Requests on their way and the readers of a key: whether one is on its way or someone reads the key,
 * the answer a refresh may share, and the refresh of restored data a reader takes.
 */
import { type Client, makeOperation, type Operation, type OperationResult } from '@urql/core';
import { answerSince, onItsWaySince } from '../ledger.ts';
import { because, currentReason, tag, tagging, type Tagging, tagOf, tagRequests } from '../reasons.ts';

/**
 * Whether a `network-only` request of the key is on its way that was sent after this
 * client's last write (a mutation sent or settled): what a refresh may share (see ledger.ts).
 */
/**
 * Whether someone reads the key now: urql holds its request open (a response in parts keeps
 * coming) until the last reader leaves, and tears it down then.
 */
export function readingNow(client: Client, key: number): boolean {
  return (tagging.get(client)?.reading.get(key) ?? 0) > 0;
}

/**
 * Whether the cache sent a query of the key to the network after the latest mutation result
 * passed it: Graphcache asks a query by itself (`it can hold Order`) while it writes a result
 * whose object is new to it, and urql dispatches the ask a microtask later, before the refetch
 * rule runs. `undefined` without `afterCacheExchange()`: what the cache sends is not seen.
 */
export function sentAfterMutation(client: Client, key: number): boolean | undefined {
  const state = tagging.get(client);
  return state?.observes ? state.sentSinceMutation.has(key) : undefined;
}

export function requestOnItsWay(client: Client, key: number): boolean {
  return onItsWaySince(client, key);
}

/** A poll's request (`refetch`, cause `poll`): as the request log tags it. */
const polls = (operation: Operation) => {
  const tag = tagOf(operation);
  return tag?.reason === 'refetch' && tag.cause?.name === 'poll';
};

/**
 * Whether the network is being asked again for the key (`isRefreshing`): a `network-only`
 * request of it is on its way, or an ask again that such a request answers, other than a
 * poll's. A mutation's ask, `refetch()`, `cache-and-network` asking after the cache answered,
 * the refresh of restored data: what the request log lists, by the same tags. The caller asks
 * only of a key whose data is on screen: a first load is not a refresh.
 */
export function refreshing(client: Client, key: number): boolean {
  const state = tagging.get(client);
  return !!state && state.ledger.requests(key).some((operation) => !polls(operation));
}

/**
 * Whether a result is data restored from the server's HTML (urql's `ssrExchange` with
 * `staleWhileRevalidate`, see `Tagging.restored`): `stale` only because its refresh is on its
 * way. A feed's first page takes it, as urql's hook hands it to a query's call site.
 */
export function restoredBySsr(client: Client, result: OperationResult): boolean {
  return !!result.stale && result.data != null && !result.error && !result.hasNext &&
    result.operation.context.requestPolicy !== 'network-only' && !!tagging.get(client)?.restored.has(result.operation.key);
}

/** Tells `told` a microtask after what `refreshing(client, key)` looks at changed; returns what stops it. */
export function watchRefreshing(client: Client, key: number, told: () => void): () => void {
  tagRequests(client);
  return tagging.get(client)!.ledger.watch(key, told);
}

/**
 * The answer of the key's `network-only` request on its way, when one is that was sent
 * after this client's last write (or after `since`, a patch's tick): what `refetch` takes
 * instead of sending another (urql shares a request of a key on its way, but not after it
 * handed the key's last result out again as stale, as it does to a reader that already
 * shows one). `undefined` (now, or as the promise's value) when none is, or when urql let go
 * of it before its answer: then the caller asks itself. A request from before the write is
 * not shared: what it answers may not show the write (see ledger.ts).
 */
export function answerOnItsWay(client: Client, key: number, since?: number): Promise<OperationResult | undefined> | undefined {
  return answerSince(client, key, since);
}

/**
 * A view's ask again of the network (the staleness rule, `stale: patch`): the answer of the key's
 * request on its way sent after this client's last write, when it brings data (it shows the
 * write; see ledger.ts `leans`, the same question for an ask through `reexecuteOperation`); else
 * `ask()`, with the reason around now, once that request answered without data or was let go of.
 */
export function answerOrAsk(client: Client, key: number, ask: () => Promise<OperationResult>): Promise<OperationResult> {
  const onItsWay = answerSince(client, key);
  if (!onItsWay) return ask();
  const why = currentReason();
  return onItsWay.then((shared) => (shared?.data != null ? shared : why ? because(why, ask) : ask()));
}

/**
 * A reader of a query subscribed. One that is not tactiql's own `cache-only` read takes the
 * refresh of restored data that was let go of (see `Tagging.owed`): a microtask later, while
 * it still reads (urql drops what nothing reads), it asks the network once, `stale`, `restored`.
 */
export function reads(state: Tagging, operation: Operation): void {
  const { key } = operation;
  state.reading.set(key, (state.reading.get(key) ?? 0) + 1);
  const waiters = operation.context.requestPolicy === 'cache-only' ? undefined : state.readWaiters.get(key);
  if (waiters) {
    state.readWaiters.delete(key);
    // A microtask later: urql counts the reader as it starts reading, which is after this.
    queueMicrotask(() => waiters.forEach((waiter) => waiter()));
  }
  if (!state.owed.has(key) || operation.context.requestPolicy === 'cache-only') return;
  queueMicrotask(() => {
    if (!state.owed.has(key) || !state.reading.get(key)) return;
    state.owed.delete(key);
    const reader = tagOf(operation);
    const refresh = makeOperation('query', operation, { ...operation.context, requestPolicy: 'network-only' });
    state.refreshing.add(key);
    // A feed's page is listed as one (`page`), as its reader is.
    state.reexecute(tag(state, refresh, { reason: 'stale', cause: { name: 'restored' }, detail: 'restored', ...(reader ? { after: reader.id, page: reader.page } : {}) }));
  });
}

/**
 * Runs `callback` once a reader of the key other than the caller's own is reading it (now, or
 * when one starts that is not a `cache-only` read): a reader that lets go then leaves the
 * request on its way (urql shares one per key, and tears it down when no one reads it).
 */
export function whenRead(client: Client, key: number, callback: () => void): void {
  const state = tagging.get(client);
  if (!state || (state.reading.get(key) ?? 0) > 1) return callback();
  let waiters = state.readWaiters.get(key);
  if (!waiters) state.readWaiters.set(key, (waiters = new Set()));
  const waiter = () => ((state.reading.get(key) ?? 0) > 1 ? callback() : whenRead(client, key, callback));
  waiters.add(waiter);
}

/** A reader left: with none left, a refresh of restored data on its way is let go of by urql, and owed to the next reader. */
export function leaves(state: Tagging, key: number): void {
  const left = (state.reading.get(key) ?? 1) - 1;
  if (left > 0) return void state.reading.set(key, left);
  state.reading.delete(key);
  state.holds.delete(key);
  if (state.refreshing.delete(key)) state.owed.add(key);
}
