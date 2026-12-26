/**
 * Why tactiql started an operation. Every operation it starts carries, in production too,
 * `operation.context.tactiql`: `{ id, reason, cause?, after? }` (one small object, without
 * the variables), so any exchange can see why it was started (a `mapExchange`, urql's
 * devtools, a header for server logs). `requestLog(client)` in `@tactiql/runtime/testing`
 * collects them.
 *
 * Each place that starts operations says why around the call (`because`): the operation
 * enters the client's `executeRequestOperation` (or `reexecuteOperation`, for one it asks
 * again) while that holds, and is tagged there. What urql's caches ask again by
 * themselves (`reexecuteOperation` outside any of tactiql's calls: the document cache's
 * refetch by type after a mutation, Graphcache asking the network after a partial
 * result) is `cache`, or `mutation` when exactly one mutation that settled just before
 * returned a type the query can contain.
 */
import { type Client, makeOperation, type Operation, type OperationContext, type OperationResult } from '@urql/core';
import { answersNetwork, keepLedger, type LedgerOf } from './ledger.ts';
import { inParts, type Payload } from './payloads.ts';
import { filter, lazy, onEnd, onPush, onStart, pipe, type Source, subscribe, take, toPromise as wonkaPromise } from 'wonka';
import { features, notInstalled } from './features.ts';
import { artifactOf } from './index.ts';
import { noteRoutes } from './routes.ts';
import { keeper } from './same-objects.ts';
import { leaves, reads } from './reasons/readers.ts';
import { inPartsMaybe, markPartErrors, mayComeInParts, restComing, told } from './reasons/server-parts.ts';
import { dropped, handedOut, observing, unfollowed } from './reasons/after-cache.ts';

export { afterCacheExchange, afterCacheOf, withAfterCache, seesForwards, holdsAfterCache, isAfterCache, ownGraphcache } from './reasons/after-cache.ts';
export { isPartError, markPartError, markRestoredPart, markRestComing, restComing, markSentByServer, isSentByServer, isRestoredPart, tellPayload, mayComeInParts } from './reasons/server-parts.ts';
export { readingNow, sentAfterMutation, requestOnItsWay, refreshing, restoredBySsr, watchRefreshing, answerOnItsWay, answerOrAsk, whenRead } from './reasons/readers.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * Why tactiql started an operation, named for what happened in the app:
 *
 * - `mount`: a component, hook or live query started it (`cause.name`: the operation), a
 *   component's `startSubscription()` too.
 * - `arguments`: its variables changed (`cause.variables`: which).
 * - `directives`: `api.setDirectives()` changed the values of the config's operation directives it is sent
 *   with (`cause.variables`: the directive variables that changed).
 * - `client`: the client of a `connect(signal)` changed (sign-in, another account): a live
 *   query or `api.watch` asks the new one (`cause.name`: the operation).
 * - `call`: the code called it: `api.fetch`, `api.query`, `api.preload`, a mutation, `api.subscription`.
 * - `refetch`: `refetch()`, a boundary's retry, or `pollInterval` (`cause.name`: `refetch`, `retry`, `poll`).
 * - `part`: a `<Later>`'s retry asked the part that failed alone, by its object's key (`cause.name`: the part's label).
 * - `mutation`: a mutation's result asked (`cause.name`: the mutation; `cause.types`: the
 *   types of its result the query can contain, when the cache asked).
 * - `subscription`: a subscription's event asked (its `refetch` option).
 * - `page`: `loadMore()` or `loadPrevious()` (`cause.name`: the feed, `cause.param`: the page
 *   parameter; `cause.direction`: `previous` for a page of a `{ previous }` feed).
 * - `consistency`: a feed asked a page again to keep its pages one list (`cause.rule`:
 *   `page one changed`, `next parameter changed`, `order`, `overlap`, `removed`: `loadMore()` of a feed paged by
 *   offsets, one of whose pages holds a row a remove the server confirmed hides).
 * - `stale`: data older than an optimistic patch, `cache-and-network` asking the network
 *   after the cache answered, an empty answer asked again (see `emptyAnswer` in
 *   optimistic/staleness.ts), a cached first part that lacks a `<Later>` part, an ask of its own
 *   Graphcache dropped, or urql's `ssrExchange` (`staleWhileRevalidate`) refreshing data the server
 *   rendered (`cause.name`: `patch`, `cache-and-network`, `empty`, `parts`, `dropped`, `restored`).
 * - `cache`: the urql cache asked again; tactiql did not.
 */
export type RequestReason = 'mount' | 'arguments' | 'directives' | 'client' | 'call' | 'refetch' | 'part' | 'mutation' | 'subscription' | 'page' | 'consistency' | 'stale' | 'cache';

/** Every `RequestReason`, in the order the table of docs/guide/debugging.md lists them. */
export const REQUEST_REASONS: readonly RequestReason[] = ['mount', 'arguments', 'directives', 'client', 'call', 'refetch', 'part', 'mutation', 'subscription', 'page', 'consistency', 'stale', 'cache'];

/** What a reason is about: `name` at least (the operation, the mutation, the feed, or what asked). */
export interface RequestCause {
  readonly name: string;
  /** `arguments`: the variables that changed. */
  readonly variables?: readonly string[];
  /** `mutation`: the types of its result the query can contain. */
  readonly types?: readonly string[];
  /** `page`: the page parameter. */
  readonly param?: unknown;
  /** `page`: `previous` for an earlier page of a `{ previous }` feed (`loadPrevious()`); absent for `loadMore()`. */
  readonly direction?: 'previous';
  /**
   * `consistency`: which rule. `mutation`: why the result could not have patched the query
   * (`list of Ticket`, `link to Ticket`, `reads Ticket.timeline`, `Ticket.assignee changed`).
   */
  readonly rule?: string;
}

/** What `operation.context.tactiql` holds. */
export interface RequestTag {
  /** Per client, in the order operations were started. */
  readonly id: number;
  readonly reason: RequestReason;
  readonly cause?: RequestCause | undefined;
  /** The `id` of the operation whose answer caused this one. */
  readonly after?: number | undefined;
  /** For people: free to change between versions. */
  readonly detail?: string | undefined;
  /** A feed's page (`startPages()`): its log entry's kind is `page`. */
  readonly page?: boolean | undefined;
  /**
   * The cache asked for it again by itself (Graphcache, after a write): while the key's
   * request is on its way, the cache sends nothing more, and hands that request's answer to
   * this, the newest operation of the key (see `requestLog`).
   */
  readonly reasked?: boolean | undefined;
}

type Why = Omit<RequestTag, 'id'>;
export interface Tag extends Omit<RequestTag, 'id'> {
  id: number;
  reason: RequestReason;
  cause?: RequestCause | undefined;
  after?: number | undefined;
  detail?: string | undefined;
}

let ambient: Why | undefined;

/**
 * An ask again kept back while its screen was hidden (see `holdOnScreen` in ledger.ts), sent as
 * the screen shows again: its reason stays what asked it (a mutation, an event), and the request
 * log's `detail` says it waited.
 */
export function sentWhenShown(operation: Operation): void {
  const tag = tagOf(operation) as Tag | undefined;
  if (tag) tag.detail = `${tag.detail ? `${tag.detail}, ` : ''}kept back while its screen was hidden, sent when it showed again`;
}

/** Runs `start` with operations it starts tagged with this reason. */
export function because<T>(why: Why, start: () => T): T {
  const before = ambient;
  ambient = why;
  try {
    return start();
  } finally {
    ambient = before;
  }
}

/** Runs `start` with this reason, unless a caller gave one already (a mutation's refetch of a view). */
export function becauseUnless<T>(why: Why, start: () => T): T {
  return ambient ? start() : because(why, start);
}

/** The reason operations started now get, for `after` links (see `pages.ts`). */
export function currentReason(): Why | undefined {
  return ambient;
}

/** The id of the client's last tagged operation: one sent later has a higher one. */
export const lastTag = (client: Client): number => tagging.get(client)?.next ?? 0;

/** The tag an operation or a result's operation carries. */
export function tagOf(operation: Operation | undefined): RequestTag | undefined {
  return operation?.context?.tactiql as RequestTag | undefined;
}

/**
 * A call site's look at the cache while its hook's own operation is the read (see `readCached`
 * in bindings.ts): marked in its context, it is no request, and the request log makes no entry
 * of it. Tagged all the same: the cache's answer is what the call site shows.
 */
export const peeking = (context: Partial<OperationContext>): Partial<OperationContext> => ({ ...context, tactiqlPeek: true });

/** An operation `peeking` marked. */
export const isPeek = (operation: Operation | undefined): boolean => operation?.context?.tactiqlPeek === true;

export interface Tagging {
  next: number;
  /** Mutations whose result passed in this task: the refetches the cache asks for now are theirs. */
  settled: { id: number; name: string; types: Set<string> }[];
  /** Per query key read now: its latest data, whose types urql's document cache asks it again by. */
  holds: Map<number, unknown>;
  /** Gives a query's result the objects its key had where they are equal. */
  keep: ReturnType<typeof keeper>;
  /** `requestLog`: told of each operation tagged and each result. */
  listeners: Set<Listener>;
  /** Tags started with `cache-and-network`, which asks the network again by itself. */
  cacheAndNetwork: WeakSet<object>;
  /** Tags of operations an answer came for. */
  answered: WeakSet<object>;
  /** Refetches the cache asked for in this pass, attributed together before urql dispatches the first of them. */
  unattributed: { own: Tag; operation: Operation; prior: Tag | undefined }[];
  /** Keys a fresh answer (not `stale`) came for: what the client fetched itself. */
  fetched: Set<number>;
  /**
   * Keys whose first answer in this pass was a `stale` one (not partial) for a key never fetched here:
   * data restored from the server's HTML (urql's `ssrExchange` with `staleWhileRevalidate`),
   * which asks the network again at once.
   */
  restored: Set<number>;
  /**
   * Reasons tactiql gave a request it asked again (`reexecuteOperation` under `because`), by
   * query key, until an operation of that key that can reach the network is dispatched, an
   * answer with data arrives for it or the key is torn down (urql drops what it queued for
   * it): urql's queue keeps one operation per key, the last asked, so another one of the
   * key (the cache asking again) can replace it before it is dispatched, and the request that
   * goes out is then that operation, which carries the reason the request was asked for.
   * Once tactiql's is dispatched, an ask of the key is the cache's own (`reasked`).
   */
  carried: Map<number, Why>;
  /** Readers subscribed now, by key: when none is left, urql lets go of the key's requests. */
  reading: Map<number, number>;
  /** What waits for another reader of a key to start (see `whenRead`). */
  readWaiters: Map<number, Set<() => void>>;
  /** The refresh of restored data on its way, by key, until its answer (see `Tagging.restored`). */
  refreshing: Set<number>;
  /**
   * Keys whose refresh of restored data was let go of before its answer: the reader it was
   * asked for left (a render that suspended and started over, React's StrictMode). The next
   * reader that subscribes (not tactiql's own `cache-only` read) asks once, for whoever reads it.
   */
  owed: Set<number>;
  /** The client's own `reexecuteOperation`. */
  reexecute: (operation: Operation) => void;
  /**
   * The client's ledger (see ledger.ts): `onItsWay(key)`, whether a `network-only` request
   * of the key went out (a refetch, a poll, the cache asking again, another reader's fetch)
   * and is on its way, until a fresh answer from the network or the key's teardown.
   */
  ledger: LedgerOf;
  /**
   * Keys whose response in parts ended on the network (its last payload, or its stream cut) while
   * the results of it still say `hasNext`: Graphcache does, for as long as its cache lacks a deferred
   * field (a part that failed, or did not come). Their latest result is the answer.
   */
  partsEnded: Set<number>;
  /**
   * What the cache forwarded, as `afterCacheExchange()` saw it: by tag; and the keys of
   * queries forwarded, until a fresh answer from the network or their teardown. Empty for
   * a client without that exchange (see `observing`).
   */
  forwarded: WeakSet<object>;
  sending: Set<number>;
  /** Whether the client has `afterCacheExchange()`: what the cache forwards is seen. */
  observes: boolean;
  /** Tags any result came for (stale ones too): the cache answered them as they passed. */
  resulted: WeakSet<object>;
  /** Mutations on their way: Graphcache holds back a miss its optimistic data blocks until they settle. */
  mutating: Set<number>;
  /** Keys asked for because the cache dropped its own ask (see `dropped`), until their answer. */
  droppedAsked: Set<number>;
  /**
   * Keys of asks for a mutation forwarded since the latest mutation result passed, until their
   * answer or teardown: a reader's own read the cache misses meanwhile waits on it (see `afterCache`).
   */
  askedForMutation: Set<number>;
  /**
   * Keys of queries the cache forwarded since the latest mutation result passed (its own ask,
   * tactiql's, a reader's), until their teardown: what the server answers them is from after that
   * result. The refetch rule leaves alone an open place of such a query (see `sentAfterMutation`).
   */
  sentSinceMutation: Set<number>;
  /** Keys whose latest answer from the network came from such an ask (with data). */
  droppedAnswered: Set<number>;
  /**
   * An answer to such an ask, with data, is passing: what the cache drops in the dispatch it
   * causes follows from it. A drop of a key in `droppedAnswered` then is two queries undoing
   * each other's data (see `dropped`). Over a microtask later.
   */
  inWake: boolean;
  /** What is on screen (see `onScreen`): told by optimistic.ts, once a view registers. */
  screen: Screen | undefined;
  /**
   * Asks of a key shown on screen (tactiql's, or the cache's own after a mutation) that urql let
   * go of before their answer, or never took because nothing read the key: urql's hooks
   * subscribe in an effect after the render commits, and a mutation's result can land in
   * between. The next reader of the key that starts asks for that reason (see `owing`).
   */
  owedAsks: Map<number, Tag>;
  /** Per key owed, the ledger's tick the ask was made at (sent, or asked when nothing took it): what pays it (see `owing`). */
  owedAt: Map<number, number>;
  /** Per key, the ask dispatched last, until an answer with data: owed when the key is torn down before it (the teardown in `tagRequests`). */
  asking: Map<number, Tag>;
  /** Tags of asks again (`reexecuteOperation`). */
  asks: WeakSet<object>;
  /** Those of them that asked the network (`network-only`): what is owed of one is an answer from the network (see `owing`). */
  networkAsks: WeakSet<object>;
}

/**
 * What the screen shows, as optimistic.ts knows it (its views register as their render commits,
 * before urql's hooks subscribe): what a view shows of a query key, and, for a key urql's
 * document cache let go of while the rule left it alone, what the screen shows of it (`refill`).
 */
export interface Screen {
  /** The data a view shows for the key (as it last received it), or `undefined` when none shows it. */
  shown(key: number): unknown;
  /** `kept`: answered with what a view that left showed (optimistic.ts's retired views), under this many confirmed patches. */
  refill(operation: Operation): { data: unknown; kept?: number } | undefined;
}

/**
 * Of a read `Screen.refill` answered with what a view that left showed: the number of confirmed
 * patches over it (the request log's `[cache: kept, 2 patches]`); `undefined` for any other.
 */
export function keptPatches(operation: Operation): number | undefined {
  return (operation.context as { tactiqlKept?: number }).tactiqlKept;
}

/** Tells the client's tagging what is on screen (optimistic.ts, once per client). */
export function onScreen(client: Client, screen: Screen): void {
  tagRequests(client);
  tagging.get(client)!.screen = screen;
}

export interface Listener {
  result?(result: OperationResult): void;
  /** A reader of the operation's results let go of them, or they ended (a mutation's, after its result). */
  ended?(operation: Operation): void;
  /** A refetch the cache asked for was found to be a mutation's, after it was tagged (and maybe dispatched): see `attribute`. */
  attributed?(tag: RequestTag): void;
  /** A payload of a response in parts, as the server sent it (`operation`: the query it answers). */
  payload?(operation: Operation, payload: Payload): void;
  /** The cache dropped its own ask (tag), and tactiql did not ask it: two queries undo each other's data (see `dropped`). */
  loop?(tag: RequestTag): void;
  /** `afterCacheExchange()` saw the cache forward a query: a request (see `requestLog`). */
  forwarded?(operation: Operation): void;
  /** `afterCacheExchange()` passed a network answer to the cache, with the operation of the request it answers. */
  answered?(result: OperationResult): void;
  /** A query the cache would have asked again after a mutation, left alone (see refetch-rule.ts): `mutation` is the mutation's tag id. */
  skipped?(mutation: number | undefined, operation: string, variables: Readonly<Record<string, unknown>>, rule: string): void;
}

export const tagging = new WeakMap<Client, Tagging>();

/**
 * Tags every operation started on the client from now on (see the module comment). Called
 * wherever tactiql meets a client; once per client.
 */
export function tagRequests(client: Client): void {
  if (tagging.has(client)) return;
  // Its wrappers are the inner ones: which answer is new enough is told by what urql itself forwards (see ledger.ts).
  // A response in parts whose stream ended answers with its latest result, which may still say `hasNext` (see `partsEnded`).
  // A first part's rest on its way answers a request from before what the app asks again; a cache's own ask of the part waits for it.
  const ledger = keepLedger(client, {
    observes: () => observing.has(client),
    partsEnded: (key) => !!tagging.get(client)?.partsEnded.has(key),
    restComing: (operation) => restComing(client, operation.key) && !tagOf(operation)?.reasked,
    refetches: (operation) => {
      const tag = tagOf(operation);
      return !!tag && !tag.reasked && tag.reason === 'refetch';
    },
    // An ask again sent after all (see `leans` in ledger.ts): owed to the key's next reader when nothing reads it.
    owes: (operation) => {
      const state = tagging.get(client);
      if (state) asked(state, operation);
    },
  });
  const execute = client.executeRequestOperation;
  const reexecute = client.reexecuteOperation;
  const state: Tagging = {
    next: 0, settled: [], holds: new Map(), keep: keeper(), listeners: new Set(), unattributed: [], answered: new WeakSet(), cacheAndNetwork: new WeakSet(), fetched: new Set(), restored: new Set(),
    reading: new Map(), readWaiters: new Map(), refreshing: new Set(), owed: new Set(), reexecute: (operation) => reexecute.call(client, operation),
    ledger, partsEnded: new Set(), forwarded: new WeakSet(), sending: new Set(), observes: observing.has(client), resulted: new WeakSet(), mutating: new Set(),
    droppedAsked: new Set(), droppedAnswered: new Set(), inWake: false, carried: new Map(), askedForMutation: new Set(), sentSinceMutation: new Set(),
    screen: undefined, owedAsks: new Map(), owedAt: new Map(), asking: new Map(), asks: new WeakSet(), networkAsks: new WeakSet(),
  };
  tagging.set(client, state);
  // What goes out: urql passes on an operation of a key it has on its way already only when
  // the key's last result was handed out again as stale (see `answerOnItsWay`). Subscribed
  // after the client's exchanges (urql starts them as it makes the client): an operation
  // seen here has passed them, its cache answered, forwarded or dropped it. An operation of a
  // key that is dispatched and may reach the network is the request asked for; a teardown of
  // the key drops what urql had queued for it (see `carried`).
  pipe(client.operations$, subscribe((operation: Operation) => {
    if (operation.kind === 'teardown' || operation.context.requestPolicy !== 'cache-only') state.carried.delete(operation.key);
    if (operation.kind === 'teardown') {
      state.sending.delete(operation.key);
      state.droppedAsked.delete(operation.key);
      // An ask urql let go of before its answer (the reader it was dispatched for left: urql's
      // Suspense read, which ends at the next operation of its key) is the next reader's, while
      // the screen shows the key.
      const ask = state.asking.get(operation.key);
      state.asking.delete(operation.key);
      if (ask && !state.answered.has(ask) && state.screen?.shown(operation.key) !== undefined) owe(state, operation.key, ask);
      return;
    }
    if (operation.kind === 'mutation') {
      const own = tagOf(operation);
      if (own) state.mutating.add(own.id);
      return;
    }
    if (operation.kind !== 'query') return;
    const own = tagOf(operation);
    if (own && state.asks.has(own)) state.asking.set(operation.key, own as Tag);
    dropped(state, operation);
  }));
  client.executeRequestOperation = ((operation: Operation) => {
    if (operation.kind === 'teardown') return execute.call(client, operation);
    const prior = tagOf(operation) as Tag | undefined;
    // A request tactiql asked again goes out for that reason, whoever's operation carries it (see `carried`).
    const carried = operation.context.requestPolicy === 'cache-only' ? undefined : state.carried.get(operation.key);
    const why: Why = carried ?? ambient ?? (prior ? again(state, prior) : { reason: 'mount', cause: { name: nameOf(operation) } });
    const tagged = tag(state, operation, why);
    const source = execute.call(client, tagged);
    // An ask owed to the key's next reader (see `owing`) goes out as the reader starts: urql's
    // hooks make their operation as they render and subscribe to it in an effect after.
    const reading = operation.kind === 'query' ? (lazy(() => {
      const owed = owing(state, tagged);
      if (!owed) return source;
      // An answer from the network is owed: a reader that would read the cache asks it beside (a
      // normalized cache still has the record from before the write; what it has shows meanwhile).
      const paying = owed.network && operation.context.requestPolicy === 'cache-first'
        ? makeOperation('query', operation, { ...operation.context, requestPolicy: 'cache-and-network' })
        : operation;
      return execute.call(client, tag(state, paying, owed.why));
    }) as unknown as typeof source) : source;
    // Observed always: a log started later hears the answers of the operations the cache asks again.
    return observed(state, tagged, reading);
  }) as Client['executeRequestOperation'];
  client.reexecuteOperation = (operation: Operation) => {
    if (operation.kind === 'teardown') return reexecute.call(client, operation);
    const prior = tagOf(operation) as Tag | undefined;
    // Replaces a request tactiql asked again in urql's queue: it goes out for that reason.
    const carried = operation.context.requestPolicy === 'cache-only' ? undefined : state.carried.get(operation.key);
    if (carried) return reexecute.call(client, asked(state, tag(state, operation, carried)));
    if (ambient) {
      const tagged = asked(state, tag(state, operation, carry(state, operation, ambient)));
      // urql's `ssrExchange` asks again for restored data while a component subscribes (its
      // reason is around): found a microtask later, as the cache's are (see `attribute`).
      if (prior && operation.context.requestPolicy === 'network-only') queueAttribution(state, tagged, prior);
      return reexecute.call(client, tagged);
    }
    // `cache-and-network`: the cache answered and asks the network again.
    if (prior && state.cacheAndNetwork.has(prior) && operation.context.requestPolicy === 'network-only') {
      return reexecute.call(client, tag(state, operation, { reason: 'stale', cause: { name: 'cache-and-network' }, after: prior.id, page: prior.page }));
    }
    const tagged = asked(state, tag(state, operation, { ...(prior ? again(state, prior) : { reason: 'cache' }), reasked: true }));
    if (process.env.NODE_ENV !== 'production') unfollowed(state, operation);
    // The cache asks while a mutation's result passes its exchange; the mutation is known
    // once that result came out, before the refetch is dispatched (a microtask later).
    // urql dispatches what it queued a microtask later, all at once: one microtask before
    // that, queued with the first, attributes every refetch of this pass.
    queueAttribution(state, tagged, prior);
    return reexecute.call(client, tagged);
  };
}

/** A request tactiql asks again: its reason holds for the key until a request of it is sent (see `carried`). */
function carry(state: Tagging, operation: Operation, why: Why): Why {
  if (operation.kind === 'query') state.carried.set(operation.key, why);
  return why;
}

/**
 * An ask again (tactiql's, or the cache's own). urql takes one only of a key something reads: one
 * of a key nothing reads now while the screen shows it (its call site committed, urql's hook
 * subscribes in an effect after) is owed to the key's next reader (see `owing`).
 */
function asked(state: Tagging, operation: Operation): Operation {
  const own = tagOf(operation) as Tag | undefined;
  if (!own || operation.kind !== 'query' || operation.context.requestPolicy === 'cache-only') return operation;
  state.asks.add(own);
  if (operation.context.requestPolicy === 'network-only') state.networkAsks.add(own);
  if (!state.reading.get(operation.key) && state.screen?.shown(operation.key) !== undefined) owe(state, operation.key, own);
  return operation;
}

/**
 * A reader of a key starts: the ask owed to it (see `Tagging.owedAsks`), whose reason its request
 * goes out for (`mutation: renameUser`, as the cache or the rule asked it), not as the reader's own
 * `mount`. The reader's operation may have been read already (urql's hook reads the cache as it
 * renders): the request is an operation of its own, as the ask would have been.
 */
function owing(state: Tagging, operation: Operation): { why: Why; network: boolean } | undefined {
  const ask = state.owedAsks.get(operation.key);
  if (!ask || operation.context.requestPolicy === 'cache-only') return undefined;
  // A request of the key sent after the client's last write is on its way (the ask itself, whose
  // teardown an exchange held back): its answer is what was owed, and comes to this reader.
  if (state.ledger.onItsWaySinceWrite(operation.key)) return undefined;
  const at = state.owedAt.get(operation.key) ?? Infinity;
  state.owedAsks.delete(operation.key);
  state.owedAt.delete(operation.key);
  // Answered already, nothing reading the key then: the cache holds an answer from the ask or after it.
  // An ask on its way when urql's hook lets go of its reader's first request (a held teardown) answers
  // either before the hook subscribes again or after; which one, React's scheduling decides, not the
  // code. Before it, nothing heard the answer and the ask stays owed: this drops it. Tested by running
  // that scenario eight times (operation-directives-graphcache-qa.test.ts, 'mutated at once after its
  // first render'), which fails in about half the runs without this check.
  if (state.ledger.answeredSince(operation.key, at)) return undefined;
  if (ask === tagOf(operation) || state.screen?.shown(operation.key) === undefined) return undefined;
  return { why: { reason: ask.reason, cause: ask.cause, after: ask.after, detail: ask.detail, page: ask.page }, network: state.networkAsks.has(ask) };
}

/** An ask is owed to the key's next reader (see `Tagging.owedAsks`), as of the tick it was made at. */
function owe(state: Tagging, key: number, ask: Tag): void {
  state.owedAsks.set(key, ask);
  state.owedAt.set(key, state.ledger.askedAt(ask));
}

/** A refetch whose cause is known a microtask later (see `attribute`). */
function queueAttribution(state: Tagging, tagged: Operation, prior: Tag | undefined): void {
  state.unattributed.push({ own: tagOf(tagged) as Tag, operation: tagged, prior });
  if (state.unattributed.length === 1) {
    queueMicrotask(() => {
      for (const { own, operation, prior } of state.unattributed.splice(0)) attribute(state, own, operation, prior);
    });
  }
}

/**
 * An operation the cache asks again by itself. One not answered yet is the same request
 * still (Graphcache hands the answer to the newest operation for the key), with its
 * reason. Otherwise which answer made the cache ask is not known (it asks while that
 * answer is still inside its exchange), so there is no `after`: `detail` names the
 * operation it repeats.
 */
function again(state: Tagging, prior: Tag): Why {
  const detail = `asks #${prior.id} again`;
  if (!state.answered.has(prior)) return { reason: prior.reason, cause: prior.cause, after: prior.after, detail, page: prior.page };
  return { reason: 'cache', detail, page: prior.page };
}

/** What `tag` put `inParts` around: the `fetch` the operation had, `undefined` for the global one. */
const fetches = new WeakMap<typeof globalThis.fetch, typeof globalThis.fetch | undefined>();

/** The `fetch` an operation was asked with, without what `tag` put around it. */
export const fetchOf = ({ context: { fetch } }: Operation): typeof globalThis.fetch | undefined => (fetch && fetches.has(fetch) ? fetches.get(fetch) : fetch);

/**
 * The operation with a new tag. It may be made of an earlier one (a result's, the one a cache asks
 * again): the app's `url`, `fetchOptions` and `meta` stay, but not that the earlier one was answered
 * by the cache or was a look at it (`peeking`), which this one's answer would be taken for.
 */
export function tag(state: Tagging, operation: Operation, why: Why): Operation {
  const tagged: Tag = { id: ++state.next, ...why };
  if (operation.context.requestPolicy === 'cache-and-network') state.cacheAndNetwork.add(tagged);
  if (tagged.page === undefined) delete (tagged as { page?: boolean }).page;
  const context: Operation['context'] = { ...operation.context, tactiql: tagged };
  const read = context.meta?.cacheOutcome;
  if (read === 'hit' || read === 'partial') context.meta = { ...context.meta, cacheOutcome: undefined } as typeof context.meta;
  if (context.tactiqlPeek && context.requestPolicy !== 'cache-only') context.tactiqlPeek = undefined;
  // A query answered in parts: its fetch keeps what urql drops of the payloads (payloads.ts).
  if (operation.kind === 'query' && inPartsMaybe(operation.query)) {
    const own = fetchOf(operation);
    context.fetch = inParts((input, init) => (own ?? globalThis.fetch)(input, init), (payload) => told(state, result, payload));
    fetches.set(context.fetch, own);
  }
  const result = makeOperation(operation.kind, operation, context);
  return result;
}

/**
 * A refetch the cache asked for: the refresh of restored data (see `Tagging.restored`), or
 * the mutation that settled just before it, when exactly one returned a type the query can contain.
 */
function attribute(state: Tagging, own: Tag, operation: Operation, prior: Tag | undefined): void {
  if (operation.context.requestPolicy === 'network-only' && state.restored.has(operation.key) && own.reason !== 'mutation') {
    own.reason = 'stale';
    own.cause = { name: 'restored' };
    own.detail = 'restored';
    if (prior) own.after = prior.id;
    if (prior?.page) (own as { page?: boolean }).page = true;
    // Its reader left already (a render that suspended and started over): urql lets go of it,
    // and the next reader asks (see `Tagging.owed`).
    if (state.reading.get(operation.key)) state.refreshing.add(operation.key);
    else state.owed.add(operation.key);
    for (const listener of state.listeners) listener.attributed?.(own as RequestTag);
    return;
  }
  if (own.reason !== 'cache') return;
  let types: readonly string[] = operation.context.additionalTypenames ?? [];
  let matching = state.settled.filter((mutation) => types.some((type) => mutation.types.has(type)));
  // urql's document cache asks a query again (`network-only`) by the types of its data too.
  if (!matching.length && operation.context.requestPolicy === 'network-only') {
    // Nothing reads it now (a call site that committed, urql's hook not subscribed yet): what the screen shows.
    types = [...typenamesIn(state.holds.get(operation.key) ?? state.screen?.shown(operation.key))];
    matching = state.settled.filter((mutation) => types.some((type) => mutation.types.has(type)));
  }
  if (matching.length !== 1) return;
  const mutation = matching[0]!;
  own.reason = 'mutation';
  const held = types.filter((type) => mutation.types.has(type));
  // The cache asked by the types of the result, with no rule of tactiql's deciding (Graphcache's
  // own lists, a query without the rule's lists): `tactiql print`'s words for it.
  own.cause = { name: mutation.name, types: held, rule: `it can hold ${held.join(', ')}` };
  own.after = mutation.id;
  // urql may have dispatched it already (Graphcache asks again while it writes a mutation's
  // result, and the client dispatches at once when it is not dispatching): a log that saw it says so too.
  for (const listener of state.listeners) listener.attributed?.(own as RequestTag);
}

/** The tagged operation each source `executeRequestOperation` returned is for (see `operationOf`). */
const sourceOperations = new WeakMap<object, Operation>();

/**
 * The operation a source of `client.query()` (or `executeRequestOperation`) dispatched,
 * once the client is tagged: urql hands every result of a key to every subscriber of the
 * key, and this tells a result of this operation from one of another's.
 */
export function operationOf(source: unknown): Operation | undefined {
  return typeof source === 'object' || typeof source === 'function' ? sourceOperations.get(source as object) : undefined;
}

/** A result of a document's operation, with the names of fields sent under keys of their own (see `OperationArtifact.names`). */
export function named(document: unknown, result: OperationResult): void {
  const names = artifactOf(document)?.names;
  if (!names) return;
  if (!features.names) throw notInstalled('a query of fields that types return differently', '@tactiql/runtime/names', 'installNames()');
  features.names(names, result);
}

/** Results of an operation, reported to the log, and a mutation's types remembered for `attribute`. */
function observed(state: Tagging, operation: Operation, source: ReturnType<Client['executeRequestOperation']>): ReturnType<Client['executeRequestOperation']> {
  const seen = new WeakSet<object>();
  const report = (result: OperationResult) => {
    if (seen.has(result)) return;
    seen.add(result);
    named(operation.query, result);
    if (operation.kind === 'query') state.keep(result, () => state.holds.get(result.operation.key) ?? state.screen?.shown(result.operation.key), () => mayComeInParts(operation));
    if (process.env.NODE_ENV !== 'production') handedOut.set(state, { count: (handedOut.get(state)?.count ?? 0) + 1, key: result.operation.key });
    // Every result passes here before it is handed out: the entities of nested feeds read again by their path are noted.
    noteRoutes(operation, result);
    const answering = tagOf(result.operation);
    if (answering && result.operation.kind === 'query') markPartErrors(state, answering, result);
    if (answering) state.resulted.add(answering);
    if (answering && !result.stale) state.answered.add(answering);
    if (result.data != null && !result.stale) {
      state.carried.delete(result.operation.key);
      state.owedAsks.delete(result.operation.key);
      state.owedAt.delete(result.operation.key);
      state.asking.delete(result.operation.key);
    }
    const { key } = result.operation;
    if (operation.kind === 'mutation' && !result.hasNext) state.mutating.delete(tagOf(operation)?.id ?? -1);
    if (result.operation.kind === 'query' && result.data != null) state.holds.set(key, result.data);
    if (!result.stale && (!result.hasNext || state.partsEnded.has(key)) && result.operation.kind === 'query' && answersNetwork(result)) {
      state.sending.delete(key);
      // The answer of an ask for a dropped one (Graphcache hands it to the newest operation of the
      // key). One without data changed nothing in the cache: it cannot have undone anything.
      if (state.droppedAsked.delete(key) && result.data != null) {
        state.droppedAnswered.add(key);
        // The cache asked again while it wrote this answer, before the answer came out of the
        // exchanges: urql dispatches that ask in a microtask queued then, which runs before this one.
        if (!state.inWake) {
          state.inWake = true;
          queueMicrotask(() => (state.inWake = false));
        }
      } else state.droppedAnswered.delete(key);
    }
    // A `cache-only` read that missed fetched nothing.
    if (!result.stale) {
      if (result.operation.context.requestPolicy !== 'cache-only') state.fetched.add(key);
      // The network answered the key: the refresh of restored data, or a request that does as well.
      if (result.operation.context.requestPolicy === 'network-only' || result.operation.context.meta?.cacheOutcome !== 'hit') {
        state.refreshing.delete(key);
        state.owed.delete(key);
      }
    }
    // Not Graphcache's partial data (`partial`), which other queries' answers made: a cache in front marks what it forwards `miss`.
    else if (result.operation.context.meta?.cacheOutcome !== 'partial' && !state.fetched.has(key) && !state.restored.has(key)) {
      // Restored data that asks the network again now (see `Tagging.restored`): known for this pass.
      state.restored.add(key);
      setTimeout(() => state.restored.delete(key), 0);
    }
    if (operation.kind === 'mutation' && result.operation.key === operation.key) {
      const own = tagOf(result.operation);
      if (own) {
        const settled = { id: own.id, name: nameOf(result.operation), types: typenamesIn(result.data) };
        state.settled.push(settled);
        // The refetches it causes are asked for while its result passes: by the next task they are all known.
        setTimeout(() => state.settled.splice(state.settled.indexOf(settled), 1), 0);
      }
    }
    for (const listener of state.listeners) listener.result?.(result);
  };
  const ended = () => {
    for (const listener of state.listeners) listener.ended?.(operation);
  };
  const piped = operation.kind === 'query'
    ? pipe(source as unknown as Source<OperationResult>, onPush(report), onStart(() => reads(state, operation)), onEnd(() => (leaves(state, operation.key), ended())))
    : pipe(source as unknown as Source<OperationResult>, onPush(report), onEnd(ended));
  // As urql's `withPromise` makes it: a source with `toPromise`, `then` and `subscribe`.
  const out = ((sink: Parameters<Source<OperationResult>>[0]) => piped(sink)) as unknown as Record<string, unknown>;
  out.toPromise = () => wonkaPromise(pipe(out as unknown as Source<OperationResult>, filter((result) => !result.stale && !result.hasNext), take(1)));
  out.then = (resolve?: (value: OperationResult) => unknown, reject?: (reason: unknown) => unknown) => (out.toPromise as () => Promise<OperationResult>)().then(resolve, reject);
  out.subscribe = (onResult: (result: OperationResult) => void) => subscribe(onResult)(out as unknown as Source<OperationResult>);
  sourceOperations.set(out, operation);
  return out as unknown as ReturnType<Client['executeRequestOperation']>;
}

/** A query the cache asked again after a mutation was not sent: the result patched it (`rule`). Told to `requestLog`. */
export function skippedBy(client: Client, mutation: number | undefined, operation: string, variables: Readonly<Record<string, unknown>>, rule: string): void {
  for (const listener of tagging.get(client)?.listeners ?? []) listener.skipped?.(mutation, operation, variables, rule);
}

/** Listens to what the client's operations are started for, and their results. */
export function listen(client: Client, listener: Listener): () => void {
  tagRequests(client);
  const state = tagging.get(client)!;
  state.listeners.add(listener);
  return () => void state.listeners.delete(listener);
}

/** The operation's name; a mutation's is its root field, as the code calls it (`mutation.approveDraft()`). */
export function nameOf(operation: Operation): string {
  const definition = operation.query.definitions.find((node) => node.kind === 'OperationDefinition') as
    | { name?: { value: string }; selectionSet: { selections: readonly { kind: string; name?: { value: string } }[] } }
    | undefined;
  if (operation.kind === 'mutation') {
    const field = definition?.selectionSet.selections.find((selection) => selection.kind === 'Field');
    if (field?.name) return field.name.value;
  }
  return definition?.name?.value ?? 'anonymous';
}

/** Every `__typename` in data. */
function typenamesIn(data: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(data)) for (const item of data) typenamesIn(item, out);
  else if (typeof data === 'object' && data !== null) {
    const record = data as Record<string, unknown>;
    if (typeof record.__typename === 'string') out.add(record.__typename);
    for (const [name, value] of Object.entries(record)) if (name !== '__typename') typenamesIn(value, out);
  }
  return out;
}
