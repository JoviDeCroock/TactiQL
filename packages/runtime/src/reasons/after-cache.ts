/**
 * `afterCacheExchange()`: an exchange right after the cache, which sees what the cache forwards
 * and what it drops, and what development says of a cache it cannot follow.
 */
import { cacheExchange, type Client, type Exchange, type ExchangeIO, fetchExchange, makeErrorResult, makeOperation, makeResult, type Operation, type OperationResult } from '@urql/core';
import { filter, map, merge, onPush, pipe, share } from 'wonka';
import { away as awayFrom } from '../directives.ts';
import { optimisticForwarded, superseded } from '../ledger.ts';
import { nameOf, type RequestReason, type RequestTag, type Tag, tag, tagging, type Tagging, tagOf } from '../reasons.ts';

declare const process: { env: { NODE_ENV?: string } };

/** Clients made with `afterCacheExchange()` (the exchange is made as the client is). */
export const observing = new WeakSet<Client>();
/** Why a call site reads a query for itself, not to have it asked again. */
const READS: ReadonlySet<RequestReason | undefined> = new Set<RequestReason>(['mount', 'arguments', 'directives', 'client']);
/** The exchange's mark, so that `connect(options)` does not add a second one. */
const AFTER_CACHE = Symbol.for('tactiql.afterCache');

/**
 * An exchange of tactiql's own, right after the cache: it sees exactly what the cache forwards
 * (`exchanges: [cacheExchange(...), afterCacheExchange(), fetchExchange]`). tactiql needs it
 * with Graphcache, to see the cache drop its own ask of a query (see `dropped`).
 * `connect(options)` puts it there by itself; a client the app makes takes this line. It
 * changes nothing of what passes. Listed above the cache (a query it passed unmarked comes
 * back with the cache's `cacheOutcome`), it stops at the first such answer and development
 * says the line to write (see `misplaced`).
 */
export function afterCacheExchange(): Exchange {
  return afterCacheOf(false);
}

/** Clients with a `normalizedCache()`: an `afterCacheExchange()` of theirs, above it or after it, does nothing. */
const normalizedOn = new WeakSet<Client>();

/**
 * `afterCacheExchange()`, or the part of `normalizedCache()` right after Graphcache
 * (`normalized`): elsewhere, a cache that forwards as Graphcache does is one the runtime was
 * not set up for (see `ownGraphcache`). An `afterCacheExchange()` on a client with a
 * `normalizedCache()` (a line kept from before it) does nothing: the one in it acts.
 */
export function afterCacheOf(normalized: boolean): Exchange {
  const exchange: Exchange = ({ client, forward }) => {
    watch(client);
    if (normalized) normalizedOn.add(client);
    // Known once every exchange is made, before the first operation.
    const redundant = () => !normalized && normalizedOn.has(client);
    let above = false;
    const unmarked = new Set<number>();
    const below = afterCache(client, forward, () => !above && !redundant(), normalized);
    return (operations$) =>
      pipe(
        operations$,
        onPush((operation: Operation) => {
          if (!cacheable(operation)) return;
          if (outcomeOf(operation)) unmarked.delete(operation.key);
          else unmarked.add(operation.key);
        }),
        below,
        onPush((result: OperationResult) => {
          if (above || redundant() || !unmarked.has(result.operation.key) || !outcomeOf(result.operation)) return;
          above = true;
          misplaced(client, result.operation);
        }),
      );
  };
  return Object.assign(exchange, { [AFTER_CACHE]: true });
}

/**
 * `connect(options)`: the exchanges, with what `afterCacheExchange()` does right after the one
 * that is the cache, found by what it does, not by where it is: urql's `cacheExchange`, else the
 * exchange that takes a query in without the cache's mark (`context.meta.cacheOutcome`) and
 * forwards it with it, as both urql's cache and Graphcache (9.0.3) do with a miss. Each
 * exchange is watched; until the cache is seen, the place right before urql's `fetchExchange`
 * acts (else before the last exchange: no cache, or a client that has asked nothing yet).
 */
export function withAfterCache(exchanges: readonly Exchange[]): Exchange[] {
  if (exchanges.some(isAfterCache)) return [...exchanges];
  // A first exchange that passes everything: the place above the first of the list.
  const all: Exchange[] = [({ forward }) => forward, ...exchanges];
  const known = all.indexOf(cacheExchange);
  const network = all.indexOf(fetchExchange);
  const fallback = known > -1 ? known : network > 0 ? network - 1 : all.length - 2;
  const caches = new WeakMap<Client, number>();
  return all.map((exchange, index): Exchange => (input) => {
    const { client } = input;
    watch(client);
    const unmarked = new Set<number>();
    const acts = () => (caches.get(client) ?? fallback) === index;
    // A cache tactiql does not know, found here: what goes into it in other directive values is refused (see `unkept`).
    const refuses = (operation: Operation) => operation.kind !== 'teardown' && exchange !== cacheExchange && caches.get(client) === index && awayFrom(client, operation);
    // It took the query in unmarked and forwards it marked: this exchange is the cache.
    const seen = (operation: Operation) => {
      if (!caches.has(client) && cacheable(operation) && unmarked.has(operation.key) && outcomeOf(operation)) caches.set(client, index);
    };
    // Each refused operation is answered with the error, the others pass.
    const refusing = (io: ExchangeIO): ExchangeIO => (operations$) => {
      const shared$ = share(operations$);
      return merge([io(pipe(shared$, filter((operation) => !refuses(operation)))), pipe(shared$, filter(refuses), map(unkept))]);
    };
    // What it forwards is seen first, so that the operation it is found by is refused too.
    const forward = refusing(afterCache(client, input.forward, acts));
    const io = refusing(exchange({ ...input, forward: (operations$) => forward(pipe(operations$, onPush(seen))) }));
    return (operations$) => io(pipe(operations$, onPush((operation: Operation) => void (cacheable(operation) && (outcomeOf(operation) ? unmarked.delete(operation.key) : unmarked.add(operation.key))))));
  });
}

/** Whether tactiql sees what the client's cache forwards (`afterCacheExchange()` acts on it). */
export function seesForwards(client: Client): boolean {
  return !!tagging.get(client)?.observes;
}

/** Marks an exchange that holds `afterCacheExchange()` (`normalizedCache()`): `connect(options)` adds none after it. */
export function holdsAfterCache(exchange: Exchange): Exchange {
  return Object.assign(exchange, { [AFTER_CACHE]: true });
}

/** Whether an exchange is `afterCacheExchange()`'s. */
export function isAfterCache(exchange: Exchange): boolean {
  return !!(exchange as unknown as Record<symbol, unknown>)[AFTER_CACHE];
}

/**
 * Graphcache (9.0.3) forwards every operation with `context.optimistic` set (`false` on a
 * query): urql's document cache leaves the context as it came.
 */
function forwardedByGraphcache(operation: Operation): boolean {
  return operation.kind === 'query' && typeof operation.context.optimistic === 'boolean';
}

/**
 * The client's cache is Graphcache's own `cacheExchange()`, not `normalizedCache()`: what a
 * normalized cache needs (its directive values kept apart, the store of mutations, what follows
 * its quirks) is not loaded, and readers could be shown another request's data. Thrown as the
 * cache forwards its first query, in production too: the same at every start, so a build
 * that ran once in development never ships it.
 */
export function ownGraphcache(): never {
  throw new Error(
    "tactiql: this client's cache is Graphcache's own cacheExchange(), which tactiql does not follow: what a normalized cache needs " +
      "is in @tactiql/runtime/graphcache. Put normalizedCache in its place, with the same options: import { normalizedCache } from " +
      "'@tactiql/runtime/graphcache'; exchanges: [normalizedCache({ ...graphcache }), fetchExchange] (it includes " +
      'afterCacheExchange(): take that line out). For offlineExchange, normalizedCache(offlineExchange({ ...graphcache })).',
  );
}

/**
 * `connect(options)` with a cache tactiql does not know (neither urql's `cacheExchange` nor
 * `normalizedCache()`), and an operation in other directive values than the client's goes into
 * it: what a cache of its own holds of other values tactiql cannot keep apart, so a reader could
 * show data of other values. The operation is answered with this error instead, in production
 * too, and nothing of it is sent: as it goes into the cache, or as the cache forwards it when that
 * is how the cache is found. An app whose operations all use the client's values never gets here.
 */
function unkept(operation: Operation): OperationResult {
  return makeErrorResult(operation, new Error(
    `tactiql: ${nameOf(operation)} is in other directive values than the client's, and this client's cache is not one tactiql knows: ` +
      "it cannot keep their results apart there. Use exchanges: [cacheExchange, fetchExchange], or on Graphcache import { normalizedCache } " +
      "from '@tactiql/runtime/graphcache'; exchanges: [normalizedCache({ ...graphcache }), fetchExchange].",
  ));
}

/** A query a cache answers or forwards marked (urql's cache and Graphcache mark what they forward). */
function cacheable(operation: Operation): boolean {
  return operation.kind === 'query' && operation.context.requestPolicy !== 'network-only';
}

/** What a cache marked the operation with (`miss` on what it forwards, `hit` on what it answered). */
function outcomeOf(operation: Operation): unknown {
  return operation.context.meta?.cacheOutcome;
}

/** The client sees what its cache forwards. */
function watch(client: Client): void {
  observing.add(client);
  const known = tagging.get(client);
  if (known) known.observes = true;
}

/**
 * What `afterCacheExchange()` does right after the cache, while `acts()`: it records what the
 * cache forwards (by tag, and the keys of queries on their way), and drops an answer older than
 * one it passed already before the cache stores it (see `superseded` in ledger.ts).
 */
function afterCache(client: Client, forward: ExchangeIO, acts: () => boolean, normalized = false): ExchangeIO {
  const forwarding = (operation: Operation) => {
    if (!normalized && acts() && forwardedByGraphcache(operation)) ownGraphcache();
    const state = tagging.get(client);
    if (!state || !acts()) return;
    if (operation.kind === 'teardown') {
      state.askedForMutation.delete(operation.key);
      state.sentSinceMutation.delete(operation.key);
      return void state.sending.delete(operation.key);
    }
    const own = tagOf(operation);
    if (own) state.forwarded.add(own);
    // Graphcache wrote the mutation's optimistic values (its optimistic config) as it forwarded it.
    if (operation.kind === 'mutation' && operation.context.optimistic === true) optimisticForwarded(client, operation);
    if (operation.kind !== 'query') return;
    state.sending.add(operation.key);
    state.sentSinceMutation.add(operation.key);
    if (own?.reason === 'mutation') state.askedForMutation.add(operation.key);
    for (const listener of state.listeners) listener.forwarded?.(operation);
  };
  // What comes back answered what was forwarded (the network, or an exchange after this one that restores it).
  const answered = (result: OperationResult) => {
    const state = tagging.get(client);
    if (!state || !acts()) return;
    // What is asked from now on is asked after this result.
    if (result.operation.kind === 'mutation') {
      state.sentSinceMutation.clear();
      return void state.askedForMutation.clear();
    }
    if (result.operation.kind !== 'query' || refilled.has(result)) return;
    if (!result.hasNext) {
      state.sending.delete(result.operation.key);
      state.askedForMutation.delete(result.operation.key);
    }
    for (const listener of state.listeners) listener.answered?.(result);
  };
  // A read the document cache missed because it let go of the key for a mutation's result the
  // rule (or `refetch: false`) left alone, while the screen shows it: answered with what the
  // screen shows (see `Screen.refill`), which the cache stores again. The screen's call site
  // committed before urql's hook subscribed, and the result landed in between: the hook's read
  // asks nothing, as it would have had it subscribed first.
  const refills = new WeakMap<Operation, { data: unknown; kept?: number }>();
  const refilled = new WeakSet<OperationResult>();
  const refill = (operation: Operation) => {
    if (operation.kind !== 'query' || operation.context.requestPolicy !== 'cache-first' || !acts()) return;
    const answer = tagging.get(client)?.screen?.refill(operation);
    if (answer) refills.set(operation, answer);
  };
  const answer = (operation: Operation) => {
    const { data, kept } = refills.get(operation)!;
    const read = makeOperation(operation.kind, operation, { ...(kept === undefined ? {} : { tactiqlKept: kept }), meta: { ...operation.context.meta, cacheOutcome: 'hit' } } as never);
    const result = makeResult(read, { data: data as Record<string, unknown> });
    refilled.add(result);
    return result;
  };
  // A reader's own read (it mounted, or its variables, directive values or client changed: `READS`)
  // the cache missed while the key's ask for the latest mutation is on its way: that answer is the reader's too (urql hands a query's results out by key).
  // The reader's call site committed before urql's hook subscribed and the mutation's result
  // landed in between: urql let the read through as the ask went out (it handed the key's last
  // result out again as stale), and Graphcache, which counts the key a miss until the answer, would
  // send it as a second request (`mount`). Subscribed first, the read is a hit and asks nothing.
  const waits = (operation: Operation) => {
    if (operation.kind !== 'query' || operation.context.requestPolicy !== 'cache-first' || !acts()) return false;
    const state = tagging.get(client);
    return !!state?.askedForMutation.has(operation.key) && READS.has(tagOf(operation)?.reason);
  };
  // Each subscription's data as it last came (see `eventRepeated`), until its teardown.
  const events = new Map<number, unknown>();
  const repeated = (result: OperationResult) => (acts() ? eventRepeated(events, result) : result);
  return (operations$) => {
    const shared = pipe(operations$, onPush(refill), onPush((operation) => operation.kind === 'teardown' && events.delete(operation.key)), share);
    const forwarded = forward(pipe(shared, filter((operation) => !refills.has(operation) && !waits(operation)), onPush(forwarding)));
    return pipe(
      merge([forwarded, pipe(shared, filter((operation) => refills.has(operation)), map(answer))]),
      filter((result) => !acts() || refilled.has(result) || !superseded(client, result)),
      map(repeated),
      onPush(answered),
    );
  };
}

/**
 * urql merges each payload of a subscription into the event before it: one with neither data nor
 * errors, and the end of the stream (`hasNext: false`), come with that event's data, the same
 * object. The runtime tells them from an event by it (`eventOf`, `completes`), which works on the
 * document cache. Graphcache reads every event out of its store, a new object each time, so they
 * are told apart here, before it: the end is marked (`tactiqlEnded`), and the empty payload has no data.
 */
function eventRepeated(events: Map<number, unknown>, result: OperationResult): OperationResult {
  const { operation, data, error } = result;
  if (operation.kind !== 'subscription') return result;
  const last = events.get(operation.key);
  events.set(operation.key, data);
  if (error || data == null || data !== last) return result;
  if (result.hasNext !== false) return { ...result, data: undefined };
  return { ...result, operation: makeOperation(operation.kind, operation, { ...operation.context, tactiqlEnded: true } as never) };
}

/**
 * Development: `afterCacheExchange()` is listed above the cache, where what it drops the cache
 * has stored already. It stops (the client is as one without it) and says the line, once.
 */
function misplaced(client: Client, operation: Operation): void {
  observing.delete(client);
  const state = tagging.get(client);
  if (state) {
    state.observes = false;
    state.sending.clear();
    state.sentSinceMutation.clear();
  }
  if (process.env.NODE_ENV === 'production') return;
  console.warn(
    `tactiql: afterCacheExchange() is listed above the cache: an answer of ${nameOf(operation)} came back to it from the cache. ` +
      'Above the cache it cannot drop an answer from before a mutation before the cache stores it, so the user can see data ' +
      'from before the mutation. Put it right after the cache: exchanges: [cacheExchange, afterCacheExchange(), fetchExchange]. ' +
      'Until then tactiql leaves it out on this client.',
  );
}

/**
 * Graphcache (9.0.3) asks a query again by itself when an answer changes what it reads. When
 * that read misses inside its loop guard (the keys it asks while a query's answer passes) it
 * sends nothing and answers nothing, and urql has handed the query's last result out again
 * as stale to its readers when the ask passed: they wait for good (`loading`). Seen as the
 * ask leaves the exchanges: no result came for it, `afterCacheExchange()` did not see the
 * cache forward it, and nothing of its key is on its way. The query is then asked once,
 * `network-only`: the request the cache meant to send (`stale`, cause `dropped`). Not while
 * a mutation is on its way (the cache sends what its optimistic data holds back once it
 * settles). Not for two queries whose answers undo each other's data: a drop in the dispatch
 * the answer to such an ask causes, of a key whose latest answer came from one too.
 *
 * Without `afterCacheExchange()` what the cache forwarded is not seen: nothing is asked (the
 * readers wait, as on urql alone); development said which line to change at the cache's
 * first such ask (see `unfollowed`).
 */
export function dropped(state: Tagging, operation: Operation): void {
  const own = tagOf(operation) as Tag | undefined;
  const { key } = operation;
  const policy = operation.context.requestPolicy;
  if (!own?.reasked || policy === 'network-only' || policy === 'cache-only') return;
  if (state.resulted.has(own) || state.forwarded.has(own) || state.sending.has(key) || state.ledger.onItsWay(key) || state.droppedAsked.has(key)) return;
  if (state.mutating.size || !state.reading.get(key)) return;
  if (!state.observes) return;
  if (state.inWake && state.droppedAnswered.has(key)) {
    for (const listener of state.listeners) listener.loop?.(own as RequestTag);
    if (process.env.NODE_ENV !== 'production') {
      console.warn(
        `tactiql: the cache dropped its own ask of ${nameOf(operation)} again, in the wake of the answer tactiql asked for the ` +
          'other query whose answer made it ask: two queries whose answers change what the other reads (an object the server ' +
          'returns differently to each) would ask each other again for good. Its readers keep what they show, as loading: ' +
          'give the two queries the same object.',
      );
    }
    return;
  }
  state.droppedAsked.add(key);
  const ask = makeOperation('query', operation, { ...operation.context, requestPolicy: 'network-only' });
  state.reexecute(tag(state, ask, { reason: 'stale', cause: { name: 'dropped' }, after: own.id, detail: `the cache dropped #${own.id}`, page: own.page }));
}

/** Clients told once that their cache asks again from its own data where tactiql sees nothing it forwards. */
const toldUnfollowed = new WeakSet<Tagging>();

/** Development, by client: the results of its operations handed out so far, and the key of the last (see `unfollowed`). */
export const handedOut = new WeakMap<Tagging, { count: number; key: number }>();

/**
 * Development: the cache asked a query again from its own data (not `network-only`: urql's
 * document cache asks the network), as a normalized cache does after a write, and tactiql sees
 * nothing of what it forwards: Graphcache's own `cacheExchange()` in an app's own client, with
 * no `afterCacheExchange()`. A cache asks while it writes another operation's answer, which comes
 * out of the exchanges right after; an app that calls `client.reexecuteOperation()` itself, on any
 * cache or none, has no answer passing, and is told nothing. Said once per client, at the first
 * such ask.
 */
export function unfollowed(state: Tagging, operation: Operation): void {
  const policy = operation.context.requestPolicy;
  if (operation.kind !== 'query' || policy === 'network-only' || policy === 'cache-only') return;
  if (state.observes || toldUnfollowed.has(state)) return;
  const before = handedOut.get(state)?.count ?? 0;
  queueMicrotask(() => {
    const last = handedOut.get(state);
    if (last && last.count !== before && last.key !== operation.key) tellUnfollowed(state, operation);
  });
}

function tellUnfollowed(state: Tagging, operation: Operation): void {
  if (toldUnfollowed.has(state)) return;
  toldUnfollowed.add(state);
  console.warn(
    `tactiql: this client's cache asked ${nameOf(operation)} again from its own data, as a normalized cache does, and tactiql sees ` +
      'nothing of what it forwards. Then an answer from before a mutation can show, a query the cache drops is never asked, and a ' +
      'query it answers with no data during a mutation sent past tactiql is not asked again. On Graphcache, put normalizedCache from ' +
      "'@tactiql/runtime/graphcache' in place of its cacheExchange, with the same options: exchanges: [normalizedCache({ ...graphcache }), " +
      "fetchExchange]. On a normalized cache of your own, put afterCacheExchange() from '@tactiql/runtime' right after it.",
  );
}
