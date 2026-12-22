/**
 * Which answer is new enough: one ledger of ticks per client, one predicate.
 *
 * A tick is taken when the client forwards a query to its exchanges (a request is sent, or
 * read from the cache), and when a mutation is sent and when it settles (this client's
 * writes). Every question "is this answer new enough" is asked of these ticks:
 *
 * 1. An answer never replaces a newer one. For one query and variables, a network answer
 *    whose request was sent before the request of an answer already passed is dropped, every
 *    payload of a response in parts too (`superseded`, called by `afterCacheExchange()` right
 *    after the cache: no cache stores it, no reader sees it; the request log says
 *    `superseded`). Without that exchange (a client of the app's own that does not list it)
 *    tactiql cannot see it, and does not guess.
 * 2. A mutation's re-ask is sent after it, at once. urql forwards no query of a key it has on
 *    its way (until that one answers, every payload of a response in parts); when a request
 *    of the key sent before this client's last write is on its way (`fromBefore`), a
 *    `network-only` ask it forwarded nothing for is forwarded all the same (`ensure`, `force`),
 *    and a cache that reads the query again from its own data (Graphcache after the mutation)
 *    has the network asked beside it (`reread`), once the mutations whose optimistic values the
 *    cache shows settled. The earlier answer falls under 1, and is dropped already while that
 *    ask is on its way.
 *    An ask again (`network-only`) of a key whose request sent after the last write is on its
 *    way is not sent: that request's answer shows the write (`leans`). It is sent after all when
 *    that request brings no data.
 * 3. `refetch()` shares only what is as new as this client's last write: a request on its
 *    way is shared when it was sent after the latest mutation event known at the call
 *    (`answerSince`), and what a refetch resolves with is an answer to such a request
 *    (`answeredSince`).
 *
 * Requests on their way are kept one by one (by tick), not by key: an older request's answer
 * that comes first leaves the newer one on its way, and shareable. A patch (optimistic.ts)
 * takes a tick of this ledger too (`stamp`), so "sent after the patch" is asked of the same clock.
 *
 * 4. A query whose every holder left the screen is not asked again (`holdOnScreen`). React
 *    removes a component from the screen at a commit and lets go of its queries later, in the
 *    passive cleanups: an ask again in between (a cache's after a mutation, a rule's) is kept
 *    back, dropped at the key's teardown, and sent when a holder shows again (a boundary that
 *    hid it shows it).
 *
 * Installed by `tagRequests` before it wraps the client: its wrappers are the inner ones.
 */
import { makeOperation, type Client, type Operation, type OperationResult } from '@urql/core';
import { filter, onEnd, onPush, onStart, pipe, subscribe, take, toPromise as wonkaPromise, type Source } from 'wonka';

declare const process: { env: { NODE_ENV?: string } };

interface Waiting {
  /** What the answer's request must have been sent after. */
  readonly since: number;
  readonly resolve: (result: OperationResult | undefined) => void;
}

interface Ledger {
  tick: number;
  /** The tick each operation the client forwarded was sent at: by its tag (`context.tactiql`), else its context. */
  readonly sent: WeakMap<object, number>;
  /** The tick of this client's latest mutation event: a mutation sent or settled. */
  wrote: number;
  /** How many of this client's mutations are sent and not settled (see `leans`). */
  writing: number;
  /**
   * The tick of the latest query of each key the client forwarded, whatever its policy, until
   * a result of the key comes: what urql has on its way, with nothing of it in yet.
   */
  readonly latest: Map<number, number>;
  /** The ticks of the `network-only` requests of each key on their way: each until its answer, all at the key's teardown. */
  readonly onItsWay: Map<number, Set<number>>;
  /** The operation of each tick in `onItsWay`: what it was asked for (its tag) is what `requests` tells. */
  readonly ways: Map<number, Operation>;
  /** Per key, what is told once a microtask after its requests on their way (or an ask leaning on one) changed (see `watch`). */
  readonly watchers: Map<number, Set<() => void>>;
  /** Keys whose watchers are told at the next microtask. */
  readonly changed: Set<number>;
  /**
   * The tick of the newest request of each key whose response in parts is coming: from its
   * first payload until a last one (or the stream's end, see `partsEnded`), whatever its policy.
   */
  readonly streaming: Map<number, number>;
  /** Per key, the write (`wrote`) a cache's own re-read of it was asked of the network after, once (see `reread`). */
  readonly reread: Map<number, number>;
  /**
   * The mutations on their way whose optimistic values the cache wrote (Graphcache forwards them
   * marked `optimistic`), by key: how many of each. While one is, `reread` waits.
   */
  readonly layered: Map<number, number>;
  /** Per key, the cache's re-read `reread` waits to ask of the network until no mutation is `layered`. */
  readonly deferred: Map<number, Operation>;
  /**
   * Per key, a `network-only` ask again not sent: a request of the key sent after the client's last
   * write was on its way (`on`, its tick), whose answer shows that write (see `leans`).
   */
  readonly leaning: Map<number, { readonly on: number; readonly operation: Operation; readonly onLatest?: boolean }>;
  /**
   * The operations (by tag) a result of which came before the client forwarded them as seen here (a
   * cache's read: it answers as the operation passes it), and per key the tick of the latest such
   * query: in already, though `latest` holds it (see `leaned`).
   */
  readonly inFirst: WeakSet<object>;
  readonly readFirst: Map<number, number>;
  /** Tells `tagRequests` of an ask again that leaned on a request whose answer did not come: owed to the key's next reader. */
  readonly owes: (operation: Operation) => void;
  /** Per key, the latest `network-only` ask of it: urql's queue keeps only the latest of a key, and so does `ensure`. */
  readonly asked: Map<number, Operation>;
  /** How many times each operation (by tag) was forwarded, and how many network answers came out with it (see `arrived`). */
  readonly forwards: WeakMap<object, number>;
  readonly answered: WeakMap<object, number>;
  /** The answers counted: every reader of the key gets the same object. */
  readonly counted: WeakSet<OperationResult>;
  /** Whether `afterCacheExchange()` is on the client (it tells which request each answer answers). */
  readonly observes: () => boolean;
  /** Development: the cache handed an answer out under another request's operation (said once). */
  told: boolean;
  /** What waits for an answer of a key to a request sent after its `since` (see `answerSince`). */
  readonly waiting: Map<number, Set<Waiting>>;
  /** With `afterCacheExchange()`: per key, the tick of the newest network answer it passed to the cache. */
  readonly passed: Map<number, number>;
  /**
   * The same, of an answer with data: what the cache holds for the key to show. An answer with no
   * data (a request that failed) is passed, and older answers are dropped after it, but the data
   * on screen is as old as before it.
   */
  readonly stored: Map<number, number>;
  /** urql's own `reexecuteOperation`, before tactiql's wrappers. */
  readonly reexecute: (operation: Operation) => void;
  /** A superseded answer was dropped: the request log marks its entry. */
  readonly superseded: Set<(operation: Operation, by: number) => void>;
  /**
   * Whether the key's response in parts ended on the network while its results still say
   * `hasNext` (Graphcache, while its cache lacks a deferred field): its latest result answers.
   */
  readonly partsEnded: (key: number) => boolean;
  /**
   * Whether an ask is the app's own (not a cache's) of a key whose rest a server sends (a first
   * part a server that streams sent): the server read that response before anything this tab
   * asked (see `ensure`).
   */
  readonly restComing: (operation: Operation) => boolean;
  /** Whether urql holds the ask's key though its response ended (see `heldWhen`), and the ask is the app's refetch (`refetch()`, a poll, a `retry`). */
  readonly holds: (operation: Operation) => boolean;
  /** Per key, the ask again kept back while every holder of the key is off the screen (see `holdOnScreen`). */
  readonly away: Map<number, Operation>;
  /** The ledger's own `reexecuteOperation`, without the check for holders off the screen. */
  ask: (operation: Operation) => void;
}

/** What holds a query's key for the screen: a call site of `startQuery()` (`live` while committed), or a reader that is always live. */
export interface Holder {
  readonly live: boolean;
  readonly request?: { readonly key: number } | undefined;
}

const holders = new WeakMap<Client, Set<Holder>>();

/**
 * Registers what holds a query's key for the screen, until the returned function lets go. While
 * every holder of a key is registered and not `live` (its component left the screen at a commit,
 * its queries not let go of yet), an ask again of the key is kept back: sent when one shows
 * again (`shownAgain`), dropped at the key's teardown. A key no holder registered for is asked
 * as before.
 */
export function holdOnScreen(client: Client, holder: Holder): () => void {
  let set = holders.get(client);
  if (!set) holders.set(client, (set = new Set()));
  set.add(holder);
  return () => void set.delete(holder);
}

/** Whether every registered holder of the key is off the screen (and there is one). */
function leaving(client: Client, key: number): boolean {
  let held = false;
  for (const holder of holders.get(client) ?? []) {
    if (holder.request?.key !== key) continue;
    if (holder.live) return false;
    held = true;
  }
  return held;
}

/**
 * A holder of the key showed again (see `holdOnScreen`): the ask kept back while none was on
 * screen is sent, `mark`ed first (the request log says it waited, see `sentWhenShown`).
 */
export function shownAgain(client: Client, key: number, mark?: (operation: Operation) => void): void {
  const ledger = ledgers.get(client);
  const operation = ledger?.away.get(key);
  if (!ledger || !operation || leaving(client, key)) return;
  ledger.away.delete(key);
  mark?.(operation);
  ledger.ask(operation);
}

const ledgers = new WeakMap<Client, Ledger>();

/** The object an operation's tick is kept by: its tag, which every copy of it carries. */
const idOf = (operation: Operation): object => (operation.context as { tactiql?: object }).tactiql ?? operation.context;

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
  /** Whether a `network-only` request of the key sent after this client's last write is on its way: its answer shows the write. */
  onItsWaySinceWrite(key: number): boolean;
  /** The tick an operation was sent at, by its tag (`context.tactiql`), else the client's tick now: when an ask was made. */
  askedAt(tag: object): number;
  /**
   * With `afterCacheExchange()`: whether the network answer the cache holds for the key answers a
   * request sent at `tick` or after (the ask itself, its answer in while nothing read the key).
   */
  answeredSince(key: number, tick: number): boolean;
  /**
   * The operations of the key's `network-only` requests on their way, and of an ask again not sent
   * because one of them answers it (`leans`): until their answer, or the key's teardown.
   */
  requests(key: number): Operation[];
  /** Tells `told` a microtask after the key's `requests` changed; returns what stops it. */
  watch(key: number, told: () => void): () => void;
}

/** The newest tick of the key's requests on their way, `undefined` when none is. */
function newestOnItsWay(ledger: Ledger, key: number): number | undefined {
  let newest: number | undefined;
  for (const tick of ledger.onItsWay.get(key) ?? []) if (newest === undefined || tick > newest) newest = tick;
  return newest;
}

/** As urql's `withPromise` makes a source: with `toPromise`, `then` and `subscribe`. */
export function withPromise(source: Source<OperationResult>): ReturnType<Client['executeRequestOperation']> {
  const out = ((sink: Parameters<Source<OperationResult>>[0]) => source(sink)) as unknown as Record<string, unknown>;
  out.toPromise = () => wonkaPromise(pipe(out as unknown as Source<OperationResult>, filter((result) => !result.stale && !result.hasNext), take(1)));
  out.then = (resolve?: (value: OperationResult) => unknown, reject?: (reason: unknown) => unknown) => (out.toPromise as () => Promise<OperationResult>)().then(resolve, reject);
  out.subscribe = (onResult: (result: OperationResult) => void) => subscribe(onResult)(out as unknown as Source<OperationResult>);
  return out as unknown as ReturnType<Client['executeRequestOperation']>;
}

/** What `keepLedger` is told of the client by `tagRequests`. */
export interface LedgerOptions {
  /** Whether `afterCacheExchange()` is on the client (it tells which request each answer answers). */
  readonly observes?: () => boolean;
  /** Whether the key's response in parts ended on the network while its results still say `hasNext`. */
  readonly partsEnded?: (key: number) => boolean;
  /**
   * Whether the rest of a first part a server sent is on its way for the ask's key, and the ask
   * is the app's own (see `restComing` in reasons.ts; a cache's own ask of the part waits for it).
   */
  readonly restComing?: (operation: Operation) => boolean;
  /** Whether an ask is the app's refetch (`refetch()`, a poll, a `<Later>`'s `retry`), not a read or a cache's own ask. */
  readonly refetches?: (operation: Operation) => boolean;
  /** An ask again that leaned on a request whose answer brought no data, or which was let go of: sent again, and owed if nothing reads the key (see `leans`). */
  readonly owes?: (operation: Operation) => void;
}

/** Keeps the client's ledger (see the module comment). Once per client, before any other wrapper. */
export function keepLedger(client: Client, { observes = () => false, partsEnded = () => false, restComing = () => false, refetches = () => false, owes = () => {} }: LedgerOptions = {}): LedgerOf {
  const view: LedgerOf = {
    onItsWay: (key) => !!ledgers.get(client)?.onItsWay.has(key),
    onItsWaySinceWrite: (key) => {
      const ledger = ledgers.get(client);
      const newest = ledger && newestOnItsWay(ledger, key);
      return newest !== undefined && newest > ledger!.wrote;
    },
    askedAt: (tag) => {
      const ledger = ledgers.get(client);
      return ledger?.sent.get(tag) ?? ledger?.tick ?? 0;
    },
    answeredSince: (key, tick) => (ledgers.get(client)?.passed.get(key) ?? -1) >= tick,
    requests: (key) => {
      const ledger = ledgers.get(client);
      if (!ledger) return [];
      const operations = [...(ledger.onItsWay.get(key) ?? [])].map((tick) => ledger.ways.get(tick)!).filter(Boolean);
      const leaning = ledger.leaning.get(key);
      return leaning ? [...operations, leaning.operation] : operations;
    },
    watch: (key, told) => {
      const ledger = ledgers.get(client);
      if (!ledger) return () => {};
      let watchers = ledger.watchers.get(key);
      if (!watchers) ledger.watchers.set(key, (watchers = new Set()));
      watchers.add(told);
      return () => {
        watchers.delete(told);
        if (!watchers.size && ledger.watchers.get(key) === watchers) ledger.watchers.delete(key);
      };
    },
  };
  if (ledgers.has(client)) return view;
  const execute = client.executeRequestOperation;
  const reexecute = client.reexecuteOperation;
  const ledger: Ledger = {
    tick: 0, sent: new WeakMap(), wrote: 0, writing: 0, latest: new Map(), onItsWay: new Map(), ways: new Map(), watchers: new Map(), changed: new Set(), streaming: new Map(), reread: new Map(), layered: new Map(), deferred: new Map(), leaning: new Map(), inFirst: new WeakSet(), readFirst: new Map(), owes, asked: new Map(), waiting: new Map(), passed: new Map(), stored: new Map(),
    reexecute: (operation) => reexecute.call(client, operation), superseded: new Set(), partsEnded, restComing, holds: (operation) => held(client, operation.key) && refetches(operation),
    forwards: new WeakMap(), answered: new WeakMap(), counted: new WeakSet(), observes, told: false, away: new Map(), ask: () => {},
  };
  ledgers.set(client, ledger);
  // What the client forwards to its exchanges, in order (urql forwards nothing of a key it has on its way).
  pipe(client.operations$, subscribe((operation: Operation) => {
    if (operation.kind === 'teardown') {
      // Its holders left: what was kept back for them is not asked.
      ledger.away.delete(operation.key);
      // An exchange holds this teardown until the answer is in (isolation.ts): still on its way.
      if (!withheld(client, operation.key)) forget(ledger, operation.key);
      return;
    }
    const tick = ++ledger.tick;
    const id = idOf(operation);
    ledger.sent.set(id, tick);
    ledger.forwards.set(id, (ledger.forwards.get(id) ?? 0) + 1);
    if (operation.kind === 'mutation') ledger.wrote = tick;
    else if (operation.kind === 'query') {
      ledger.latest.set(operation.key, tick);
      if (ledger.inFirst.has(id)) ledger.readFirst.set(operation.key, tick);
    }
    if (operation.kind === 'query' && operation.context.requestPolicy === 'network-only') {
      // A request of the key goes out: what an ask leaned on is newer still.
      ledger.leaning.delete(operation.key);
      const ways = ledger.onItsWay.get(operation.key);
      if (ways) ways.add(tick);
      else ledger.onItsWay.set(operation.key, new Set([tick]));
      ledger.ways.set(tick, operation);
      changed(ledger, operation.key);
    }
  }));
  client.executeRequestOperation = ((operation: Operation) => {
    const source = execute.call(client, operation) as unknown as Source<OperationResult>;
    if (operation.kind === 'mutation') {
      let settled = false;
      const settles = () => {
        if (settled) return;
        settled = true;
        ledger.writing--;
        ledger.wrote = ++ledger.tick;
        unlayer(client, ledger, operation.key);
      };
      // Let go of before its result (its caller left): it may have run on the server all the same.
      return withPromise(pipe(
        source,
        onStart(() => void ledger.writing++),
        onPush((result) => !result.hasNext && settles()),
        onEnd(settles),
      ));
    }
    if (operation.kind !== 'query') return withPromise(source);
    return withPromise(pipe(
      source,
      onPush((result) => {
        // A read the cache handed out as the operation passed it (the document cache marks one `stale` while
        // the key's request is let go of): in before the operation is seen forwarded.
        if (result.operation.key === operation.key && !ledger.sent.has(idOf(result.operation))) ledger.inFirst.add(idOf(result.operation));
        if (!result.stale && result.operation.key === operation.key) {
          ledger.latest.delete(operation.key);
          answeredLatest(ledger, operation.key, result);
        }
        if (!result.stale && result.operation.key === operation.key && networkAnswer(result)) {
          if (!result.hasNext || ledger.partsEnded(operation.key)) ledger.streaming.delete(operation.key);
          else {
            const tick = ledger.sent.get(idOf(result.operation)) ?? 0;
            if (!((ledger.streaming.get(operation.key) ?? -1) >= tick)) ledger.streaming.set(operation.key, tick);
          }
        }
        if ((result.hasNext && !ledger.partsEnded(operation.key)) || result.stale || result.operation.key !== operation.key || !networkAnswer(result) || ledger.counted.has(result)) return;
        ledger.counted.add(result);
        arrived(ledger, result);
      }),
      // urql dispatches as the source starts: by the next microtask it forwarded the ask, or not.
      onStart(() => {
        if (operation.context.requestPolicy !== 'network-only') return;
        ledger.asked.set(operation.key, operation);
        queueMicrotask(() => ensure(ledger, operation));
      }),
    ));
  }) as Client['executeRequestOperation'];
  ledger.ask = (operation: Operation) => {
    if (leans(ledger, operation, refetches)) return;
    // urql holds the key, nothing of it on its way, and would drop this ask: let go first (see `heldWhen`).
    if (operation.kind === 'query' && operation.context.requestPolicy !== 'network-only' && held(client, operation.key)) {
      ledger.reexecute(makeOperation('query', operation, { ...operation.context, requestPolicy: 'cache-first' }));
    }
    ledger.reexecute(operation);
    if (operation.kind !== 'query') return;
    // urql dispatches what it queued a microtask later (queued first, so it runs before this);
    // a mutation whose result is passing has settled by then.
    const policy = operation.context.requestPolicy;
    if (policy === 'network-only') {
      ledger.asked.set(operation.key, operation);
      queueMicrotask(() => ensure(ledger, operation));
    }
    // A cache asking a query again from its own data (Graphcache, after a mutation): see `reread`.
    else if (policy !== 'cache-only') queueMicrotask(() => reread(client, ledger, operation));
  };
  client.reexecuteOperation = (operation: Operation) => {
    // Every holder of the key left the screen at a commit that has not let go of it yet (rule 4).
    if (operation.kind === 'query' && leaving(client, operation.key)) return void ledger.away.set(operation.key, operation);
    ledger.ask(operation);
  };
  return view;
}

/** Whether an exchange holds back the teardown of the key's request on its way (see `withheldWhen`). */
let withheld: (client: Client, key: number) => boolean = () => false;

/**
 * Tells the ledger which teardowns an exchange holds back until their request's answer is in
 * (isolation.ts, an ask again after a mutation in other values): the request stays on its way.
 */
export function withheldWhen(predicate: (client: Client, key: number) => boolean): void {
  withheld = predicate;
}

/** A teardown held back went on after its answer (nothing subscribed again): nothing of the key is on its way. */
export function teardownWent(client: Client, key: number): void {
  const ledger = ledgers.get(client);
  if (ledger) forget(ledger, key);
}

/** Whether urql holds a key whose response ended (see `heldWhen`). */
let held: (client: Client, key: number) => boolean = () => false;

/**
 * Tells the ledger which keys urql holds although nothing of them is on its way: their latest
 * result says `hasNext` once their response ended (Graphcache's read lacking a part that failed
 * or was cut, see parts.ts). urql drops every ask of such a key that is not `network-only`, the
 * cache's own after a write to it included: the ledger lets urql go of it first, as `forward` does.
 */
export function heldWhen(predicate: (client: Client, key: number) => boolean): void {
  held = predicate;
}

/**
 * Whether a request of the key sent before this client's last write is on its way: a
 * `network-only` one, a query nothing of which is in yet (a first load's `cache-first` miss),
 * or a response in parts still coming. What it answers may not show the write. The one
 * question every ask that urql would not forward is decided by (`ensure`, `reread`).
 */
function fromBefore(ledger: Ledger, key: number): boolean {
  const newest = newestOnItsWay(ledger, key);
  const latest = ledger.latest.get(key);
  const streaming = ledger.streaming.get(key);
  return (newest !== undefined && newest < ledger.wrote) || (latest !== undefined && latest < ledger.wrote) || (streaming !== undefined && streaming < ledger.wrote);
}

/**
 * A `network-only` ask urql forwarded nothing for (it has the key on its way): forwarded all
 * the same when what urql has on its way was sent before this client's last write (`fromBefore`).
 * The earlier answer then falls under rule 1, every payload of a response in parts included.
 */
function ensure(ledger: Ledger, operation: Operation): void {
  // An ask of the key after it took its place, as in urql's queue.
  const latest = ledger.asked.get(operation.key);
  if (latest && latest !== operation) return;
  ledger.asked.delete(operation.key);
  // The rest of a first part a server sent answers a request read before this ask: as one from before a write.
  // urql holds a key whose response ended (`heldWhen`): a page that hydrated a response a server sent
  // whose part failed or was cut reads Graphcache again as it commits, and the read lacks the part and
  // says more comes. Nothing of the key is on its way, yet urql drops every ask of it: the app's
  // refetch (`refetch()`, a poll, a `retry`) would wait for good. It is forwarded. Any other ask stays
  // dropped: Graphcache's own of the part it lacks would be a request the page did not make (the part's
  // `<Later>` shows its fallback). The QA13 tests of a streamed page whose part did not come, hydrated on
  // Graphcache, hold both: refetch() sends one request and settles, and hydration sends none.
  if (ledger.sent.has(idOf(operation)) || !(fromBefore(ledger, operation.key) || ledger.restComing(operation) || ledger.holds(operation))) return;
  force(ledger, operation);
}

/**
 * A `network-only` ask again (a cache's, or tactiql's: after a mutation, the staleness of a view)
 * of a key whose request sent after this client's last write is on its way: that request's answer
 * shows the write, and is the answer this ask would bring. It is not sent: it leans on that
 * request (`leaning`, the latest of the key). A second write while that request is on its way
 * makes it older than the write, and the ask after it is sent. The app's own refetch is always
 * sent (the app asked for a request), and so is an ask the ledger forwards itself (`force`).
 *
 * Never while a mutation of this client is on its way: a cache asks again as the mutation's result
 * passes its exchange, before the mutation settled here, and a request sent while it ran (after it
 * was sent) may have been read by the server before it.
 */
function leans(ledger: Ledger, operation: Operation, refetches: (operation: Operation) => boolean): boolean {
  if (operation.kind !== 'query' || operation.context.requestPolicy !== 'network-only' || refetches(operation) || ledger.holds(operation) || ledger.writing) return false;
  const newest = newestOnItsWay(ledger, operation.key);
  if (newest === undefined || newest <= ledger.wrote) return false;
  ledger.leaning.set(operation.key, { on: newest, operation });
  changed(ledger, operation.key);
  return true;
}

/**
 * What an ask leaned on answered (or was let go of, `result` undefined): with data, it answered
 * the ask too. Without (an error, an empty answer, a teardown before the answer), the ask is sent
 * after all; urql takes it only of a key something reads, and one nothing reads now is owed to the
 * key's next reader (`owes`).
 */
function leaned(ledger: Ledger, key: number, result: OperationResult | undefined): void {
  const leaning = ledger.leaning.get(key);
  // A result of another request of the key (an older one) while the one leaned on is on its way. A
  // reader's query the ask waits on (`onLatest`) is decided as its result comes (`answeredLatest`).
  if (!leaning || (result && ledger.onItsWay.get(key)?.has(leaning.on))) return;
  ledger.leaning.delete(key);
  changed(ledger, key);
  if (result?.data != null) return;
  // After the teardown or the answer is through urql: a reader that subscribes again has by then.
  queueMicrotask(() => {
    const { operation } = leaning;
    // A query of the key forwarded after the write with nothing of it in yet (a reader that
    // subscribed again, the cache lacking the key): its result tells, the cache's read or the
    // network's answer. One the cache answered as it passed is in already.
    const latest = ledger.latest.get(key);
    if (latest !== undefined && latest > ledger.wrote && ledger.readFirst.get(key) !== latest) {
      ledger.leaning.set(key, { on: latest, operation, onLatest: true });
      return void changed(ledger, key);
    }
    ledger.owes(operation);
    ledger.reexecute(operation);
  });
}

/** The result of a query forwarded after the write that an ask leans on (`onLatest`): a network answer with data answers it, a read of the cache does not. */
function answeredLatest(ledger: Ledger, key: number, result: OperationResult): void {
  const leaning = ledger.leaning.get(key);
  if (!leaning?.onLatest) return;
  ledger.leaning.delete(key);
  changed(ledger, key);
  if (networkAnswer(result) && result.data != null) return;
  ledger.owes(leaning.operation);
  ledger.reexecute(leaning.operation);
}

/**
 * A cache asked a query again from its own data (Graphcache after a mutation that returned an
 * object it reads) while a request of it from before the write is on its way: the network is
 * asked too, `network-only`, so that the answer from before the write is superseded (rule 1)
 * instead of writing over the mutation's result when it comes. urql's document cache asks
 * `network-only` itself (`ensure`).
 */
function reread(client: Client, ledger: Ledger, operation: Operation): void {
  // Once per write: what this ask brings is from after it, and the cache reads again as it comes.
  if (ledger.reread.get(operation.key) === ledger.wrote || !fromBefore(ledger, operation.key)) return;
  // A mutation's optimistic values are in the cache (Graphcache's optimistic config). Graphcache
  // layers the results of queries by when they were sent, and a query sent now lies above those
  // values: its answer, read by the server before the mutation, would cover them until the
  // mutation answers. Asked once no such mutation is on its way (see `unlayer`); the answer from
  // before is dropped already when this ask is on its way (`superseded`).
  if (ledger.layered.size) {
    ledger.deferred.set(operation.key, operation);
    return;
  }
  ledger.reread.set(operation.key, ledger.wrote);
  const { tactiql: _tag, tactiqlStamp: _stamp, tactiqlSent: _sent, meta: _meta, ...context } = operation.context as Operation['context'] & Record<string, unknown>;
  // Through the client's own method: tagged as a request of its own (its line in the log).
  client.reexecuteOperation(makeOperation('query', operation, { ...context, requestPolicy: 'network-only' }));
}

/**
 * `afterCacheExchange()` saw the cache forward a mutation marked `optimistic`: it wrote the
 * mutation's optimistic values (Graphcache's optimistic config), which lie under every query sent
 * from now until the mutation settles.
 */
export function optimisticForwarded(client: Client, operation: Operation): void {
  const ledger = ledgers.get(client);
  if (!ledger || operation.kind !== 'mutation') return;
  ledger.layered.set(operation.key, (ledger.layered.get(operation.key) ?? 0) + 1);
}

/** A mutation settled: once none whose optimistic values the cache shows is on its way, the re-reads that waited are asked. */
function unlayer(client: Client, ledger: Ledger, key: number): void {
  const count = ledger.layered.get(key);
  if (count === undefined) return;
  if (count > 1) ledger.layered.set(key, count - 1);
  else ledger.layered.delete(key);
  if (ledger.layered.size || !ledger.deferred.size) return;
  const waited = [...ledger.deferred.values()];
  ledger.deferred.clear();
  // After the cache's own reads of the mutation's result, as `reread` runs (once per write either way).
  queueMicrotask(() => {
    for (const operation of waited) reread(client, ledger, operation);
  });
}

/**
 * Has urql forward a query although it has the key on its way. urql lets a key go again when
 * it is asked for it with another policy while on its way (it then forwards nothing for that
 * ask): the ask after it is forwarded. The one way tactiql makes urql forward what it holds
 * (`ensure`; `letGo` lets go only).
 */
function force(ledger: Ledger, operation: Operation): void {
  release(ledger, operation);
  ledger.reexecute(operation);
}

/** Has urql let go of a key it holds: an ask of it with another policy, for which it forwards nothing. */
function release(ledger: Ledger, operation: Operation): void {
  ledger.reexecute(makeOperation('query', operation, { ...operation.context, requestPolicy: 'cache-first' }));
}

/** Nothing of the key is on its way any more (its teardown, or urql let go of it): what waited for one of its requests hears. */
function forget(ledger: Ledger, key: number): void {
  ledger.latest.delete(key);
  for (const tick of ledger.onItsWay.get(key) ?? []) ledger.ways.delete(tick);
  if (ledger.onItsWay.has(key)) changed(ledger, key);
  ledger.onItsWay.delete(key);
  ledger.streaming.delete(key);
  leaned(ledger, key, undefined);
  settle(ledger, key, undefined, undefined);
}

/**
 * Lets urql go of a query's key it holds. urql forwards no request of a key from its request
 * until a result of it says it is complete (urql 6.0.4); Graphcache (9.0.3) hands a read of
 * its cache that lacks a deferred part out as still coming (`hasNext`), also when nothing of it
 * is on its way (the part failed, the stream was cut), so every later ask of the key, its own
 * included, is dropped. urql lets a key go when it is asked for it with another policy while
 * it holds it, and forwards nothing for that ask: the next ask is forwarded. Only for a key
 * urql holds (its latest result says `hasNext`): otherwise that ask would be forwarded.
 *
 * Nothing of the key is on its way then (parts.ts lets go only of a response that streams
 * nothing more): the ledger forgets its requests of the key, as at a teardown, and what
 * waited for one of them asks itself.
 */
export function letGo(client: Client, operation: Operation): void {
  const ledger = ledgers.get(client);
  if (!ledger) return void client.reexecuteOperation(makeOperation('query', operation, { ...operation.context, requestPolicy: 'cache-first' }));
  forget(ledger, operation.key);
  release(ledger, operation);
}

/**
 * A network answer of a query came out of the exchanges (once per answer): the request it
 * answers is no longer on its way, and what waits for the key hears.
 *
 * Which request that is: as `afterCacheExchange()` passed it, else as its operation says. A
 * normalized cache (Graphcache) hands every answer out with the latest operation it saw for
 * the key: without the exchange, an answer that comes out with an operation more often than
 * that operation was forwarded answers another request, which nothing here can name. The
 * oldest on its way is counted as answered then (one answer per request), and the
 * operation's tick stays what the answer is taken for: two requests of a key on their way
 * at once and no exchange, an older answer that comes first is taken for the newer one's
 * (see `rewritten`). A response in parts whose stream ended answers with a result that still
 * says `hasNext`, which `afterCacheExchange()` does not pass as an answer: it answers its own
 * request, as its operation says.
 */
function arrived(ledger: Ledger, result: OperationResult): void {
  const { key } = result.operation;
  const id = idOf(result.operation);
  const tick = result.hasNext ? ledger.sent.get(id) : answerTick(ledger, result);
  const ways = ledger.onItsWay.get(key);
  const answers = (ledger.answered.get(id) ?? 0) + 1;
  ledger.answered.set(id, answers);
  const again = answers > (ledger.forwards.get(id) ?? 0);
  if (tick !== undefined && ways?.has(tick)) answeredOne(ledger, key, tick);
  else if (ways && again && !ledger.observes()) answeredOne(ledger, key, Math.min(...ways));
  if (again && !ledger.observes()) rewritten(ledger, result);
  leaned(ledger, key, result);
  settle(ledger, key, result, tick);
}

/** The request of the key sent at `tick` is not on its way any more. */
function answeredOne(ledger: Ledger, key: number, tick: number): void {
  const ways = ledger.onItsWay.get(key);
  ways?.delete(tick);
  if (ways && !ways.size) ledger.onItsWay.delete(key);
  ledger.ways.delete(tick);
  changed(ledger, key);
}

/** The key's requests on their way changed: its watchers are told a microtask later, once for what changed meanwhile. */
function changed(ledger: Ledger, key: number): void {
  if (!ledger.watchers.has(key)) return;
  if (!ledger.changed.size) {
    queueMicrotask(() => {
      const keys = [...ledger.changed];
      ledger.changed.clear();
      for (const each of keys) for (const told of [...(ledger.watchers.get(each) ?? [])]) told();
    });
  }
  ledger.changed.add(key);
}

/**
 * Development: an answer came out of the cache with the operation of a request answered
 * already, and the client lists no `afterCacheExchange()`. Said once per client.
 */
function rewritten(ledger: Ledger, result: OperationResult): void {
  if (process.env.NODE_ENV === 'production' || ledger.told) return;
  ledger.told = true;
  console.warn(
    `tactiql: the user can see data from before the mutation: an answer of ${operationName(result.operation)} came out of the cache ` +
      'under the operation of a request answered already. A normalized cache (Graphcache) hands every answer out as the latest ' +
      'request of its query and variables, so with two of them on their way at once nothing after the cache can tell which ' +
      'request an answer is for: one from before a mutation shows as if from after it, lets go of its optimistic value and ' +
      "settles a refetch(). The line that fixes it: add afterCacheExchange() from '@tactiql/runtime' right after the cache, " +
      'exchanges: [cacheExchange({ ...graphcache }), afterCacheExchange(), fetchExchange] (connect(options) does it by itself).',
  );
}

/** The operation's name, for people. */
function operationName(operation: Operation): string {
  const definition = operation.query.definitions.find((node) => node.kind === 'OperationDefinition') as { name?: { value: string } } | undefined;
  return definition?.name?.value ?? 'a query';
}

/**
 * A network answer of the key came (to the request sent at `tick`), or urql let go of the key
 * (`undefined`): what waits for it hears. What waits for an answer to a request sent after
 * its `since` hears an older one only when nothing sent after `since` is on its way any more:
 * it is told there is none (`undefined`), and asks itself.
 */
function settle(ledger: Ledger, key: number, result: OperationResult | undefined, tick: number | undefined): void {
  const waiting = ledger.waiting.get(key);
  if (!waiting) return;
  const newest = newestOnItsWay(ledger, key);
  for (const each of [...waiting]) {
    const older = !!result && tick !== undefined && tick <= each.since;
    if (older && newest !== undefined && newest > each.since) continue;
    waiting.delete(each);
    each.resolve(older ? undefined : result);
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

/** A new tick, for an event that is no request: a patch (optimistic.ts). Requests sent after it have later ticks. */
export function stamp(client: Client): number {
  const ledger = ledgers.get(client);
  return ledger ? ++ledger.tick : 0;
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
 * `since` (this client's last write, or a patch's tick): what `refetch` takes instead of
 * sending another. `undefined` (now) when none is; as the promise's value when urql let go of
 * the key before an answer, or when every such request was answered by an older answer.
 */
export function answerSince(client: Client, key: number, since = lastWrite(client)): Promise<OperationResult | undefined> | undefined {
  const ledger = ledgers.get(client);
  const newest = ledger && newestOnItsWay(ledger, key);
  if (!ledger || newest === undefined || newest < since) return undefined;
  return new Promise((resolve) => {
    let waiting = ledger.waiting.get(key);
    if (!waiting) ledger.waiting.set(key, (waiting = new Set()));
    waiting.add({ since, resolve });
  });
}

/**
 * With `afterCacheExchange()`: whether the newest network answer with data it passed for the key
 * (the one the cache now holds) answers a request sent after `since`. `undefined` when it passed
 * none: no such exchange (an app's own client), or no answer of the key yet. A normalized cache
 * hands an answer out with the latest operation it saw for the key, so only this exchange,
 * which sees each answer with the operation that was sent, knows which request it answers.
 */
export function passedSince(client: Client, key: number, since: number): boolean | undefined {
  const ledger = ledgers.get(client);
  if (ledger?.passed.get(key) === undefined) return undefined;
  const tick = ledger.stored.get(key);
  return tick !== undefined && tick > since;
}

/**
 * With `afterCacheExchange()` where it sees what the cache stores: the tick of the request whose
 * answer the cache holds for the key (the newest with data it passed), which a network answer
 * the cache hands out now is. `undefined` without the exchange, or before an answer of the key.
 */
export function passedTick(client: Client, key: number): number | undefined {
  const ledger = ledgers.get(client);
  return ledger?.observes() ? ledger.stored.get(key) : undefined;
}

/** Whether a `network-only` request of the key sent after this client's last write is on its way. */
export function onItsWaySince(client: Client, key: number): boolean {
  const ledger = ledgers.get(client);
  const newest = ledger && newestOnItsWay(ledger, key);
  return !!ledger && newest !== undefined && newest >= ledger.wrote;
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
  if (!ledger || !networkAnswer(result)) return false;
  const { key } = result.operation;
  const tick = ledger.sent.get(idOf(result.operation));
  if (tick === undefined) return false;
  // From before the client's last write, while an ask of the key sent after the write is on its
  // way (`reread`, `ensure`, a refetch): that one answers with the write, and this one, passed,
  // would show the data from before it until then.
  const coming = newestOnItsWay(ledger, key);
  const newest = tick < ledger.wrote && coming !== undefined && coming > ledger.wrote ? coming : ledger.passed.get(key);
  if (newest !== undefined && tick < newest) {
    // A response in parts: every payload of it is dropped, its first one too (a cache would store
    // it over the newer answer); the log hears of it once, and it is answered with its last one.
    const id = idOf(result.operation);
    if (!droppedParts.has(id)) for (const listener of ledger.superseded) listener(result.operation, newest);
    if (result.hasNext) {
      droppedParts.add(id);
      return true;
    }
    droppedParts.delete(id);
    // Answered all the same, by what shows nowhere: what waited for this request alone asks itself.
    answeredOne(ledger, key, tick);
    settle(ledger, key, result, Number.NEGATIVE_INFINITY);
    return true;
  }
  // A payload of a response in parts passes as its first did (its tick is not older than its own).
  ledger.passed.set(key, tick);
  if (result.data != null) ledger.stored.set(key, tick);
  return false;
}

/** The responses in parts `superseded` drops, by request, until their last payload. */
const droppedParts = new WeakSet<object>();
