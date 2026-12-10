/**
 * Which answer is new enough: one ledger of ticks per client, one predicate.
 *
 * A tick is taken when the client forwards a query to its exchanges (a request is sent, or
 * read from the cache), and when a mutation is sent and when it settles (this client's
 * writes). Every question "is this answer new enough" is asked of these ticks:
 *
 * 1. An answer never replaces a newer one. For one query and variables, a network answer
 *    whose request was sent before the request of an answer already passed is dropped
 *    (`superseded`, called by `afterCacheExchange()` right after the cache: no cache stores
 *    it, no reader sees it; the request log says `superseded`). Without that exchange (a
 *    client of the app's own that does not list it) nogql cannot see it, and does not guess.
 * 2. A mutation's re-ask is sent after it. urql forwards no query of a key it has on its way
 *    (until that one answers); when it forwarded nothing for a `network-only` ask and the
 *    request on its way was sent before this client's last write, the ask is forwarded all
 *    the same (`forward`), and the earlier answer falls under 1.
 * 3. `refetch()` shares only what is as new as this client's last write: a request on its
 *    way is shared when it was sent after the latest mutation event known at the call
 *    (`answerSince`), and what a refetch resolves with is an answer to such a request
 *    (`answeredSince`).
 *
 * Installed by `tagRequests` before it wraps the client: its wrappers are the inner ones.
 */
import { makeOperation, type Client, type Operation, type OperationResult } from '@urql/core';
import { filter, onEnd, onPush, onStart, pipe, subscribe, take, toPromise as wonkaPromise, type Source } from 'wonka';

interface Waiting {
  /** What the answer's request must have been sent after. */
  readonly since: number;
  readonly resolve: (result: OperationResult | undefined) => void;
}

interface Ledger {
  tick: number;
  /** The tick each operation the client forwarded was sent at: by its tag (`context.nogql`), else its context. */
  readonly sent: WeakMap<object, number>;
  /** The tick of this client's latest mutation event: a mutation sent or settled. */
  wrote: number;
  /** The tick of the latest `network-only` request of each key, until a network answer of the key or its teardown. */
  readonly onItsWay: Map<number, number>;
  /** What waits for an answer of a key to a request sent after its `since` (see `answerSince`). */
  readonly waiting: Map<number, Set<Waiting>>;
  /** With `afterCacheExchange()`: per key, the tick of the newest network answer it passed to the cache. */
  readonly passed: Map<number, number>;
  /** urql's own `reexecuteOperation`, before nogql's wrappers. */
  readonly reexecute: (operation: Operation) => void;
  /** A superseded answer was dropped: the request log marks its entry. */
  readonly superseded: Set<(operation: Operation, by: number) => void>;
  /**
   * Whether the key's response in parts ended on the network while its results still say
   * `hasNext` (Graphcache, while its cache lacks a deferred field): its latest result answers.
   */
  readonly partsEnded: (key: number) => boolean;
}

const ledgers = new WeakMap<Client, Ledger>();

/** The object an operation's tick is kept by: its tag, which every copy of it carries. */
const idOf = (operation: Operation): object => (operation.context as { nogql?: object }).nogql ?? operation.context;

/**
 * A result the network gave, not a read of the cache: an answer with neither data nor errors
 * too. A `cache-only` read gives one only when Graphcache hands it a network answer (the
 * newest operation of the key): with data or an error, not a miss.
 */
export function answersNetwork(result: OperationResult): boolean {
  const read = result.operation.context.meta?.cacheOutcome;
  if (read === 'hit' || read === 'partial') return false;
  if (result.operation.context.requestPolicy !== 'cache-only') return true;
  return (typeof result.data === 'object' && result.data !== null) || !!result.error;
}

/** A query's network answer. */
const networkAnswer = (result: OperationResult): boolean => result.operation.kind === 'query' && answersNetwork(result);

/** What `tagRequests` keeps of a client's ledger. */
export interface LedgerOf {
  /** Whether a `network-only` request of the key is on its way, whenever it was sent. */
  onItsWay(key: number): boolean;
}

/** As urql's `withPromise` makes a source: with `toPromise`, `then` and `subscribe`. */
function withPromise(source: Source<OperationResult>): ReturnType<Client['executeRequestOperation']> {
  const out = ((sink: Parameters<Source<OperationResult>>[0]) => source(sink)) as unknown as Record<string, unknown>;
  out.toPromise = () => wonkaPromise(pipe(out as unknown as Source<OperationResult>, filter((result) => !result.stale && !result.hasNext), take(1)));
  out.then = (resolve?: (value: OperationResult) => unknown, reject?: (reason: unknown) => unknown) => (out.toPromise as () => Promise<OperationResult>)().then(resolve, reject);
  out.subscribe = (onResult: (result: OperationResult) => void) => subscribe(onResult)(out as unknown as Source<OperationResult>);
  return out as unknown as ReturnType<Client['executeRequestOperation']>;
}

/** Keeps the client's ledger (see the module comment). Once per client, before any other wrapper. */
export function keepLedger(client: Client, partsEnded: (key: number) => boolean = () => false): LedgerOf {
  const view: LedgerOf = { onItsWay: (key) => !!ledgers.get(client)?.onItsWay.has(key) };
  if (ledgers.has(client)) return view;
  const execute = client.executeRequestOperation;
  const reexecute = client.reexecuteOperation;
  const ledger: Ledger = {
    tick: 0, sent: new WeakMap(), wrote: 0, onItsWay: new Map(), waiting: new Map(), passed: new Map(),
    reexecute: (operation) => reexecute.call(client, operation), superseded: new Set(), partsEnded,
  };
  ledgers.set(client, ledger);
  // What the client forwards to its exchanges, in order (urql forwards nothing of a key it has on its way).
  pipe(client.operations$, subscribe((operation: Operation) => {
    if (operation.kind === 'teardown') {
      ledger.onItsWay.delete(operation.key);
      settle(ledger, operation.key, undefined);
      return;
    }
    const tick = ++ledger.tick;
    ledger.sent.set(idOf(operation), tick);
    if (operation.kind === 'mutation') ledger.wrote = tick;
    else if (operation.kind === 'query' && operation.context.requestPolicy === 'network-only') ledger.onItsWay.set(operation.key, tick);
  }));
  client.executeRequestOperation = ((operation: Operation) => {
    const source = execute.call(client, operation) as unknown as Source<OperationResult>;
    if (operation.kind === 'mutation') {
      let settled = false;
      const settles = () => {
        if (settled) return;
        settled = true;
        ledger.wrote = ++ledger.tick;
      };
      // Let go of before its result (its caller left): it may have run on the server all the same.
      return withPromise(pipe(source, onPush((result) => !result.hasNext && settles()), onEnd(settles)));
    }
    if (operation.kind !== 'query') return withPromise(source);
    return withPromise(pipe(
      source,
      onPush((result) => {
        if ((result.hasNext && !ledger.partsEnded(operation.key)) || result.stale || result.operation.key !== operation.key || !networkAnswer(result)) return;
        ledger.onItsWay.delete(operation.key);
        settle(ledger, operation.key, result);
      }),
      // urql dispatches as the source starts: by the next microtask it forwarded the ask, or not.
      onStart(() => {
        if (operation.context.requestPolicy === 'network-only') queueMicrotask(() => ensure(ledger, operation));
      }),
    ));
  }) as Client['executeRequestOperation'];
  client.reexecuteOperation = (operation: Operation) => {
    ledger.reexecute(operation);
    // urql dispatches what it queued a microtask later (queued first, so it runs before this);
    // a mutation whose result is passing has settled by then.
    if (operation.kind === 'query' && operation.context.requestPolicy === 'network-only') queueMicrotask(() => ensure(ledger, operation));
  };
  return view;
}

/**
 * A `network-only` ask urql forwarded nothing for (it has the key on its way): forwarded all
 * the same when the request on its way was sent before this client's last write.
 */
function ensure(ledger: Ledger, operation: Operation): void {
  if (ledger.sent.has(idOf(operation))) return;
  const tick = ledger.onItsWay.get(operation.key);
  if (tick !== undefined && tick < ledger.wrote) forward(ledger, operation);
}

/**
 * Has urql forward a `network-only` query although it has the key on its way. urql lets a
 * key go again when it is asked for it with another policy while on its way (it then
 * forwards nothing for that ask): the `network-only` ask after it is forwarded.
 */
function forward(ledger: Ledger, operation: Operation): void {
  ledger.reexecute(makeOperation('query', operation, { ...operation.context, requestPolicy: 'cache-first' }));
  ledger.reexecute(operation);
}

/**
 * Lets urql go of a query's key it holds. urql forwards no request of a key from its request
 * until a result of it says it is complete (urql 6.0.4); Graphcache (9.0.3) hands a read of
 * its cache that lacks a deferred part out as still coming (`hasNext`), also when nothing of it
 * is on its way (the part failed, the stream was cut), so every later ask of the key, its own
 * included, is dropped. urql lets a key go when it is asked for it with another policy while
 * it holds it, and forwards nothing for that ask: the next ask is forwarded. Only for a key
 * urql holds (its latest result says `hasNext`): otherwise that ask would be forwarded.
 */
export function letGo(client: Client, operation: Operation): void {
  const ledger = ledgers.get(client);
  const reexecute = ledger ? ledger.reexecute : (each: Operation) => client.reexecuteOperation(each);
  reexecute(makeOperation('query', operation, { ...operation.context, requestPolicy: 'cache-first' }));
}

/** A network answer of the key came, or urql let go of the key (`undefined`): what waits for it hears. */
function settle(ledger: Ledger, key: number, result: OperationResult | undefined): void {
  const waiting = ledger.waiting.get(key);
  if (!waiting) return;
  const tick = result && answerTick(ledger, result);
  for (const each of [...waiting]) {
    if (result && tick !== undefined && tick <= each.since) continue;
    waiting.delete(each);
    each.resolve(result);
  }
  if (!waiting.size) ledger.waiting.delete(key);
}

/** The tick of the request a network answer answers: as `afterCacheExchange()` passed it, else as its operation says. */
function answerTick(ledger: Ledger, result: OperationResult): number | undefined {
  return ledger.passed.get(result.operation.key) ?? ledger.sent.get(idOf(result.operation));
}

/** The tick of this client's latest write (a mutation sent or settled): what a refetch called now must be newer than. */
export function lastWrite(client: Client): number {
  return ledgers.get(client)?.wrote ?? 0;
}

/** The client's tick now: what a refetch called now is (see `lastWrite`). */
export function now(client: Client): number {
  return ledgers.get(client)?.tick ?? 0;
}

/**
 * The predicate: whether a network answer is to a request sent after `since` (a tick,
 * `lastWrite` when a caller started). An answer whose request is not known (sent before
 * the ledger, or not a query) counts.
 */
export function answeredSince(client: Client, result: OperationResult, since: number): boolean {
  const ledger = ledgers.get(client);
  if (!ledger || !since) return true;
  const tick = answerTick(ledger, result);
  return tick === undefined || tick > since;
}

/**
 * The answer of the key's `network-only` request on its way, when one is that was sent after
 * this client's last write: what `refetch` takes instead of sending another. `undefined`
 * (now) when none is; as the promise's value when urql let go of the key before an answer.
 */
export function answerSince(client: Client, key: number): Promise<OperationResult | undefined> | undefined {
  const ledger = ledgers.get(client);
  const tick = ledger?.onItsWay.get(key);
  if (!ledger || tick === undefined || tick < ledger.wrote) return undefined;
  const since = ledger.wrote;
  return new Promise((resolve) => {
    let waiting = ledger.waiting.get(key);
    if (!waiting) ledger.waiting.set(key, (waiting = new Set()));
    waiting.add({ since, resolve });
  });
}

/**
 * With `afterCacheExchange()`: whether the newest network answer it passed for the key (the
 * one the cache now holds) answers a request sent after `since`. `undefined` when it passed
 * none: no such exchange (an app's own client), or no answer of the key yet. A normalized cache
 * hands an answer out with the latest operation it saw for the key, so only this exchange,
 * which sees each answer with the operation that was sent, knows which request it answers.
 */
export function passedSince(client: Client, key: number, since: number): boolean | undefined {
  const tick = ledgers.get(client)?.passed.get(key);
  return tick === undefined ? undefined : tick > since;
}

/** Whether a `network-only` request of the key sent after this client's last write is on its way. */
export function onItsWaySince(client: Client, key: number): boolean {
  const ledger = ledgers.get(client);
  const tick = ledger?.onItsWay.get(key);
  return !!ledger && tick !== undefined && tick >= ledger.wrote;
}

/** Hears of each answer `superseded` drops: the operation it answered, and the tick of the newer answer. */
export function onSuperseded(client: Client, listener: (operation: Operation, by: number) => void): () => void {
  const ledger = ledgers.get(client);
  if (!ledger) return () => {};
  ledger.superseded.add(listener);
  return () => ledger.superseded.delete(listener);
}

/**
 * Rule 1, where `afterCacheExchange()` sees the network's answers before any cache stores
 * them, with the operation that was sent: whether this one is dropped, its request sent
 * before the request of an answer passed already for the same key.
 */
export function superseded(client: Client, result: OperationResult): boolean {
  const ledger = ledgers.get(client);
  if (!ledger || result.hasNext || !networkAnswer(result)) return false;
  const { key } = result.operation;
  const tick = ledger.sent.get(idOf(result.operation));
  if (tick === undefined) return false;
  const newest = ledger.passed.get(key);
  if (newest !== undefined && tick < newest) {
    for (const listener of ledger.superseded) listener(result.operation, newest);
    return true;
  }
  ledger.passed.set(key, tick);
  return false;
}
