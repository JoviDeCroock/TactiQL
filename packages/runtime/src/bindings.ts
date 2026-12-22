import {
  CombinedError,
  createRequest,
  stringifyVariables,
  type AnyVariables,
  type Client,
  type DocumentInput,
  type Operation,
  type OperationContext,
  type OperationResult,
} from '@urql/core';
import {
  notCompiled,
  toDocument,
  withTypenames,
  type MutationOptions,
  type OperationArtifact,
  type Pages,
  type PagesOptions,
  type QueryErrorEntry,
  type QueryOptions,
  type RefetchOptions,
  type SubscriptionOptions,
} from './index.ts';
import {
  addRenderCheck,
  answerOf,
  cachePartial,
  completeResult,
  carried,
  checkSessionClient,
  completes,
  consumePreload,
  fromNetwork,
  guardUncompiled,
  cachelessFrom,
  eventOf,
  firstPart,
  isDefinition,
  missedElsewhere,
  mutationExecutor,
  onAnswer,
  preloaded,
  readCache,
  requestPolicyOf,
  sameShape,
  skippedBy,
  targetOf,
  warnPreloadMismatch,
  feedMisuse,
  isFeedDefinition,
  type CompiledDefinition,
  type CompiledFeedDefinition,
  networkAnswer,
} from './client.ts';
import { isRestored, sharedRender, streams } from './hydration.ts';
import { answeredSince, holdOnScreen, lastWrite, now as tickNow, shownAgain } from './ledger.ts';
import { answerOnItsWay, answerOrAsk, because, becauseUnless, sentWhenShown, currentReason, isPartError, isRestoredPart, peeking, readingNow, refreshing as refreshingKey, restComing, restoredBySsr, tagOf, tagRequests, watchRefreshing, whenRead, type RequestCause } from './reasons.ts';
import { askedAgain, followParts, pageError, partGiven, partsEnded, partsMissing, place } from './parts.ts';
import { errorEntries, NO_ERRORS, queryError } from './errors.ts';
import { guardData, markStale } from './guard.ts';
import { now } from './clock.ts';
import { callDirectives, changedBy, contextOf, directivesSeen, onDirectivesChange, sentWith } from './directives.ts';
import { currentRender } from '@tactiql/runtime/request';
import * as optimism from './optimistic.ts';
import { waitsForCache } from './isolation.ts';
import type { createPages, PageCallback, PagesHost, PagesThen, PageVariables } from './pages.ts';
import { features, notInstalled } from './features.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * The hooks a view library and its urql binding provide. React with `urql` and Preact
 * with `@urql/preact` share this shape, so one implementation serves both.
 */
/**
 * A boundary's renders, as call sites suspended under it hear of them: each render settles
 * what they suspend on, so they render again with the props the render gave them (see
 * `orDirectivesChange`). Made by `boundaryRenders()`.
 */
export interface BoundaryRenders {
  /** Calls `listener` at the boundary's next render, once; returns what stops that. */
  onRender(listener: () => void): () => void;
  /** The boundary renders: what listened is called and let go. */
  rendered(): void;
}

/** What a boundary that renders suspended call sites again keeps (see `BoundaryRenders`). */
export function boundaryRenders(): BoundaryRenders {
  let listeners = new Set<() => void>();
  return {
    onRender(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    rendered() {
      // Let go first: a call site that renders again and suspends listens anew, for the next render.
      const heard = listeners;
      listeners = new Set();
      for (const listener of heard) listener();
    },
  };
}

export interface UrqlHooks {
  useQuery(args: {
    query: DocumentInput;
    variables?: AnyVariables;
    context?: Partial<OperationContext>;
    pause?: boolean;
  }): readonly [
    {
      data?: unknown;
      error?: CombinedError | undefined;
      operation?: Operation | undefined;
      stale?: boolean;
      fetching?: boolean;
      /** More of the response is to come (`@defer`): urql's hooks hand out each payload merged in. */
      hasNext?: boolean;
    },
    ...unknown[],
  ];
  /** The client of the Provider above; throws `noClient(entry)` when there is none. */
  useClient(entry: string): Client;
  useState<S>(initial: () => S): readonly [S, (update: (previous: S) => S) => void];
  useEffect(effect: () => () => void, deps: readonly unknown[]): void;
  /**
   * An effect that runs when the render is committed, before paint and before the
   * browser handles another event: what a call site registers there is what is on
   * screen (for `refetch`), and mounted views register for optimistic updates there,
   * so a mutation started right after data appears reaches them. Falls back to `useEffect`.
   */
  useLayoutEffect?(effect: () => () => void, deps: readonly unknown[]): void;
  /** Whether a component is rendering right now, for the development check in `refetch`. */
  isRendering?(): boolean;
  /** Whether this render hydrates HTML a server rendered (React tells by `useSyncExternalStore`'s server snapshot). */
  useHydrating?(): boolean;
  /**
   * The boundary above the call site that settles what it suspends on when the boundary renders
   * again (Preact's `QueryBoundary`): Preact renders a suspended component with its new props only
   * once what it threw settles. React renders it again on its own: no such hook.
   */
  useBoundary?(): BoundaryRenders | undefined;
  /**
   * Whether `useQuery` runs in urql's Suspense mode and suspends until its result is
   * there (the default). When false it does not suspend, and `startQuery` suspends
   * itself until the result of the request is in (`awaitResult`).
   */
  suspense?: boolean;
  /**
   * Whether a server's render can stream a `<Later>`'s part after the rest of the page, with
   * what the browser hydrates it from (`connect({ stream: true })`): React's (`<Hydrate>` sends
   * each part with its HTML). Without it (Preact: no `<Hydrate>` yet) a server renders the
   * complete result, whatever the api says.
   */
  streamsOnServer?: boolean;
}

/** Development: a call site that renders the complete result though its api says `stream: true` (see `streamsOnServer`), said once. */
let saidNoStream = false;

/**
 * What compiled code calls in place of `mutation.field(args, options)`:
 * `mutation(artifact, "field", variables, options)`.
 */
export type MutationExecutor = (
  artifact?: OperationArtifact,
  field?: string,
  variables?: Record<string, unknown>,
  options?: MutationOptions<unknown, string, unknown>,
) => Promise<unknown>;

type Reducer = (previous: unknown, event: unknown) => unknown;

/**
 * What compiled code calls in place of `subscription.field(args, reducer?, options?)`:
 * `subscription(artifact, "field", variables, reducer?, options?)`.
 */
export type SubscriptionExecutor = (
  artifact?: OperationArtifact,
  field?: string,
  variables?: Record<string, unknown>,
  reducerOrOptions?: Reducer | SubscriptionOptions,
  options?: SubscriptionOptions,
) => unknown;

export interface Bindings {
  /**
   * The runtime behind the generated `startQuery`. Source code calls it without
   * arguments; the compiler passes in the operation and its variables. It suspends
   * until the data is there, so the result reads like plain data.
   */
  startQuery(artifact?: OperationArtifact, variables?: Record<string, unknown>, options?: QueryOptions): unknown;
  /** The GraphQL errors of the result the data of a query started with `partial: true` came from; see the generated `errorsOf`. */
  errorsOf(target: unknown): readonly QueryErrorEntry[];
  /** Whether what a query shows belongs to earlier arguments (`keepPrevious`); see the generated `isStale`. */
  isStale(target: unknown): boolean;
  /** Whether the network is being asked again for the arguments a query shows (not by a poll); see the generated `isRefreshing`. */
  isRefreshing(target: unknown): boolean;
  /**
   * `startQuery(definition, arg?, options?)`: runs a definition (see `defineQuery`) and
   * returns what its callback reads from the data. Source code calls it this way; it is
   * not compiled, the definition carries its operation.
   */
  startQuery(definition: CompiledDefinition, argOrOptions?: unknown, options?: QueryOptions, handle?: object): unknown;
  /**
   * The runtime behind the generated `startPages`. Source code passes the two
   * callbacks (after the source, for a feed whose first page comes with its parent);
   * the compiler puts the operation and a function computing each page's variables in
   * front of them.
   */
  startPages(artifact?: OperationArtifact | CompiledFeedDefinition, variables?: PageVariables | unknown, ...rest: unknown[]): Pages<unknown>;
  /** Runs what `startQuery()` or `startPages()` returned again; see the generated `refetch`. */
  refetch(target: unknown, options?: RefetchOptions): Promise<void>;
  /** The runtime behind the generated `startMutation`: a stable executor per client. */
  startMutation(): MutationExecutor;
  /** The runtime behind the generated `startSubscription`. */
  startSubscription(): SubscriptionExecutor;
  /** The runtime behind `useAction`: an async function with its pending state and last error. */
  useAction<A extends unknown[], R>(action: (...args: A) => Promise<R>): readonly [run: (...args: A) => Promise<R | undefined>, pending: boolean, error: Error | undefined];
}

/** What `useAction` keeps across renders. */
interface ActionSite {
  action: (...args: never[]) => Promise<unknown>;
  running: number;
  mounted: boolean;
  run: ((...args: never[]) => Promise<unknown>) | undefined;
}

/** A request started because the hook had no result for the current variables. */
interface Awaited {
  promise: Promise<void>;
  result: OperationResult | undefined;
  /** A response in parts is read here until it is complete or a reader of the call site takes over (see `firstPart`). */
  stop?: () => void;
  /** When its failure was first handed out here, if it failed: it is held from then (see `moment`). */
  failed?: Moment;
  /**
   * What the cache kept of a response in parts left midway, or a feed's restored first page: handed
   * out until the request's answer is the entry's result (see `awaitResult`).
   */
  kept?: OperationResult;
}

/** When a failure was first handed out: the moment (see `moment`) and the time. */
interface Moment {
  moment: number;
  at: number;
}

/**
 * Clients on which a query committed. Before that, urql's cache holds only what server
 * rendering put there (urql's `ssrExchange` restores it), so a first render that finds data
 * in it is hydrating what the server rendered.
 */
const committed = new WeakSet<Client>();

/**
 * The client a call site's request was made for, in the context urql copies into every
 * operation of it: urql's hook carries the previous client's result over when its client
 * changes (the state of a `Provider` switch merges with it), and this tells it apart.
 */
const CLIENT = Symbol('tactiql.client');

/** The client an operation's context names (see `CLIENT`), if it names one. */
const clientOf = (operation: Operation | undefined): Client | undefined =>
  (operation?.context as { [CLIENT]?: Client } | undefined)?.[CLIENT];

/**
 * One context per client, artifact, request policy and Suspense mode: urql restarts a
 * query whose context object changes.
 */
const queryContexts = new WeakMap<Client, WeakMap<OperationArtifact, Map<string, Partial<OperationContext>>>>();

function queryContext(client: Client, artifact: OperationArtifact, requestPolicy?: QueryOptions['requestPolicy'], suspense = true): Partial<OperationContext> {
  let byArtifact = queryContexts.get(client);
  if (!byArtifact) queryContexts.set(client, (byArtifact = new WeakMap()));
  let byPolicy = byArtifact.get(artifact);
  if (!byPolicy) byArtifact.set(artifact, (byPolicy = new Map()));
  const id = `${suspense} ${requestPolicy ?? ''}`;
  let context = byPolicy.get(id);
  if (!context) {
    context = withTypenames(artifact, requestPolicy ? { suspense, requestPolicy, [CLIENT]: client } : { suspense, [CLIENT]: client })!;
    byPolicy.set(id, context);
  }
  return context;
}

/** What holds a key of a call site for the screen (see `QuerySite.holders`). */
interface KeyHolder {
  live: boolean;
  readonly request: { readonly key: number };
  /** Lets go of its registration (`holdOnScreen`). */
  release: () => void;
}

/** The call site's holder of the key on the client, registered on first use. */
function holderOf(site: QuerySite, client: Client, key: number): KeyHolder {
  site.holders ??= new WeakMap();
  let byKey = site.holders.get(client);
  if (!byKey) site.holders.set(client, (byKey = new Map()));
  let holder = byKey.get(key);
  if (!holder) {
    const made: KeyHolder = { live: site.live && site.request?.client === client && site.request.key === key, request: { key }, release: () => {} };
    made.release = holdOnScreen(client, made);
    byKey.set(key, (holder = made));
  }
  return holder;
}

/** The call site no longer holds the key: its query of the key is let go of. */
function letGoOfKey(site: QuerySite, client: Client, key: number): void {
  const byKey = site.holders?.get(client);
  byKey?.get(key)?.release();
  byKey?.delete(key);
}

/** A request `refetch` can run again. */
interface Fetch {
  artifact: OperationArtifact;
  client: Client;
  query: DocumentInput;
  variables: Record<string, unknown>;
  key: number;
  context: Partial<OperationContext>;
}

/**
 * A `startQuery()` call site across clients: what it remembers on each client it rendered
 * with since its last commit, and the one on screen. Everything it remembers belongs to
 * one client: rendered under another (a `Provider` switch: logging out and in as someone
 * else), it starts from nothing there, and once that render commits the others are dropped.
 */
interface QueryOwner {
  byClient: Map<Client, QuerySite>;
  /** The site of the render committed last. */
  current: QuerySite | undefined;
}

/** A `startQuery()` call site on one client: what it asks for now, and the last data it showed. */
interface QuerySite {
  /** The call site this is part of, on this client. */
  owner: QueryOwner;
  /** Committed and not unmounted since. */
  live: boolean;
  /**
   * The request of the render committed last: what is on screen. A render that is not
   * committed (a pending React transition) does not change it.
   */
  request: Fetch | undefined;
  /**
   * The data of the latest result that had some, and the request it belongs to. Set while
   * rendering, so it may belong to a render that is not committed (a pending transition).
   */
  good: Snapshot | undefined;
  /** `good` as of the render committed last: what is on screen. */
  shown: Snapshot | undefined;
  /** What a skipped query hands out: its root with nothing selected. */
  empty: object | undefined;
  /** The latest result of the request on screen, and whether it is being refreshed. */
  last: object | undefined;
  loading: boolean;
  /** What `isRefreshing` said of the data the last render handed out: the call site renders again when it changes. */
  refreshing: boolean;
  /**
   * The request the call site mounted with while its client was hydrating (no query on it
   * had committed yet): `cache-and-network` and `network-only`, the call's or the client's,
   * read it as `cache-first`. Cleared when the variables change; a site made for another
   * client (see `QueryOwner`) is not hydrating.
   */
  hydrating: number | undefined;
  /**
   * Per client, a holder of each key the call site's queries hold for the screen (see
   * `holdOnScreen`): the request committed last is live; one whose variables changed is not,
   * from the commit that left it until the passive cleanup lets go of its query.
   */
  holders?: WeakMap<Client, Map<number, KeyHolder>>;
  /** What was handed out of `good`: the data with any optimistic overlays applied. */
  handed: unknown;
  /** Renders the call site again, when overlays change what it shows. */
  update(): void;
  /** The latest answer from the network a held call site heard of (see `held` in `query`). */
  heard?: OperationResult | undefined;
}

/** Data a call site received: the request it belongs to, and the errors of the result it came with. */
interface Snapshot {
  key: number;
  /** Always an object: a result without data is a failure, or not in yet (see `answerOf`). */
  data: object;
  /** The variables it was fetched with, which the development guard compares reads with. */
  variables: Record<string, unknown>;
  errors: readonly QueryErrorEntry[];
  /** The error the result came with (a query with `partial: true` shows such data). */
  error?: CombinedError | undefined;
  /** From a response still arriving in parts (`hasNext`): a first load shows them as they come (see parts.ts). */
  open?: boolean;
}

/** Data `startQuery()` handed out: the call sites that showed it, and the request it came from (none when it was skipped). */
interface Root {
  sites: Set<QuerySite>;
  request: Fetch | undefined;
}

/** What `errorsOf`, `isStale` and `isRefreshing` say about data `startQuery()` handed out. */
interface Handed {
  errors: readonly QueryErrorEntry[];
  stale: boolean;
  refreshing: boolean;
}

export { skippedBy };

export { sameShape };
const NO_VARIABLES: Record<string, unknown> = Object.freeze({}) as Record<string, unknown>;
const IDLE = Object.freeze({ pending: false, error: undefined });
const NOT_STALE: Handed = Object.freeze({ errors: NO_ERRORS, stale: false, refreshing: false });

/**
 * One subscription stream, from when it is opened until it is closed. Events and a
 * reducer's state belong to the stream, not to its variables: going back to
 * variables used before opens a new stream that starts from nothing.
 */
interface Stream {
  client: Client;
  key: number;
  context: Partial<OperationContext> | undefined;
  /**
   * The object types whose queries refetch on each of its events: the option of the render
   * that opened it, then of each commit that shows it. Never a later render's for other
   * variables: an event of this stream arriving before its cleanup is not theirs.
   */
  refetch: readonly string[] | undefined;
  /** Its `insert` and `remove`, given as `refetch` is, and the overlay of each list its events went into (see `event`). */
  lists: optimism.EventLists;
}

/** What a call site has received: from which stream, and whether anything yet. */
interface Received {
  stream: Stream | undefined;
  /** Whether an event has arrived; `value` is the latest one, or what the reducer made of them. */
  received: boolean;
  value?: unknown;
  error?: CombinedError | undefined;
}

/** State a call site keeps across renders that is not rendered itself. */
interface CallSite {
  /** The stream open right now, if any. */
  open: Stream | undefined;
  /** The field and reducer of the latest render, used to fold the next event. */
  field: string;
  reducer: Reducer | undefined;
}

const NOTHING_RECEIVED: Received = Object.freeze({ stream: undefined, received: false });

/** The policies that ask the network whatever the cache has. */
const NETWORK_POLICIES: ReadonlySet<string> = new Set(['network-only', 'cache-and-network']);

/**
 * Requests a render waited for (it suspended until the result was in), by client and key,
 * and when it came in: the render that mounts with it reads it from the cache instead of
 * asking again, whatever the policy (`network-only` would send the request a second time
 * as urql's hook subscribes on mount). Like a preload: once that render commits, the next
 * request follows the policy.
 */
const waited = new WeakMap<Client, Map<number, number>>();

/** A render waited for this request, which came in without an error. */
export function waitedFor(client: Client, key: number): void {
  let byKey = waited.get(client);
  if (!byKey) waited.set(client, (byKey = new Map()));
  byKey.set(key, now());
}

/** Whether a render waited for this request moments ago and none has mounted with it since. */
function justWaited(client: Client, key: number): boolean {
  const at = waited.get(client)?.get(key);
  return at !== undefined && now() - at < 30_000;
}

/** A render that mounted with what was waited for committed: the next request follows its policy. */
export function mountedWith(client: Client, key: number): void {
  waited.get(client)?.delete(key);
}

/** What urql's hook hands out while paused. */
const PAUSED = Object.freeze({ fetching: false, stale: false }) as { operation?: undefined; fetching: boolean; stale: boolean };

/**
 * Whether a client has no cache exchange. Known from the first answer from the network
 * (a cache exchange marks the requests it passes on, see `cachelessFrom`), or else asked: a
 * cache exchange (urql's document cache, Graphcache) answers a `cache-only` read at once, a
 * miss included; without one, the read goes on to the fetch exchange, which it leaves before
 * anything is sent (urql's fetch waits a tick first), and nothing answers. A read that finds
 * data says nothing (`ssrExchange` answers what the server rendered, with or without a
 * cache; urql hands a request that is still subscribed its last result, a cache's or the
 * network's): then it is asked with variables nothing is kept or subscribed for.
 */
function cacheless(client: Client, query: DocumentInput, variables: Record<string, unknown>): boolean {
  let known = cachelessFrom(client);
  if (known !== undefined) return known;
  // A read in other values than the client's home, before its cache is known, waits for it (see
  // isolation.ts): that nothing answers says nothing. The call site subscribes, as under a cache
  // (without one, React sends its first request twice), and the next call site asks again.
  if (waitsForCache(client, createRequest(query, variables))) return false;
  const read = (values: Record<string, unknown>) => client.readQuery(query, values, { requestPolicy: 'cache-only' });
  let answer = read(variables);
  // Nothing answered also when a request for these variables is on its way (urql does not
  // send the read then), and data says nothing (above): asked again with variables nothing is sent for.
  if (!answer || answer.data != null) answer = read({ ...variables, $tactiqlProbe: true });
  known = answer === null;
  cachelessFrom(client, known);
  return known;
}

/**
 * A failed first load is held: every render that asks for its request gets the same
 * failure, and nothing is sent, until something happens after it was first handed out
 * that only a new render follows. Then the next render that asks sends the request again.
 *
 * - Held for the renders of its moment: the view library renders the call site again
 *   before the error boundary shows the failure (React renders again to recover from the
 *   error, after yielding in the middle of a render; siblings under one boundary ask for
 *   the same request; a sibling's Suspense resolving renders them again). Those renders
 *   must all throw it, or the boundary never shows it and the request is sent again.
 * - While the error shows, the call site is not rendered at all: nothing is sent.
 * - Let go by a `QueryBoundary` retry; by input from the user anywhere in the page (a
 *   click, a key or pointer press, a form submit, a history navigation: what resets a
 *   hand-written error boundary or mounts the component again); and otherwise a second after
 *   the render pass that first handed it out finished (a reset or a remount done by code
 *   alone). Never by another component's render or commit: in Preact a sibling commits
 *   (its Suspense resolving, a clock ticking) while the failing one's boundary has not
 *   shown the failure yet, and that render would send the request again. The second counts
 *   from a task after that pass (see `failedNow`), not from the failure: a render that takes
 *   longer than that (a slow component, a busy CPU) must not let go of a failure the boundary
 *   has not shown yet.
 */
let moment = 0;

/** Starts a new moment: a failure handed out before it is asked for anew. */
function nextMoment(): void {
  moment++;
}

/** How long a failure is held without a new moment, in milliseconds. */
let failureHeld = 1000;

/** For tests: how long failures are held without a new moment, in milliseconds. */
export function holdFailures(ms: number): void {
  failureHeld = ms;
}

/** Failures handed out whose hold has not started yet, and what waits for them to start. */
let starting = 0;
let onStarted: (() => void)[] = [];

/**
 * For tests: resolves once the hold of every failure handed out so far has started (see
 * `failedNow`). With `holdFailures(-1)` they are all let go then: a remount asks again.
 */
export function failureHoldsStarted(): Promise<void> {
  return starting ? new Promise((resolve) => onStarted.push(resolve)) : Promise.resolve();
}

/** Whether a failure first handed out then is let go now (see `moment`). */
function released(failed: Moment): boolean {
  return failed.moment < moment || now() - failed.at > failureHeld;
}

/**
 * A failure handed out now: held for this moment, and for a second from the first task
 * after the render pass handing it out. A render pass runs in one task; one that yields
 * (React, after a long render) goes on in a task its scheduler queued before the first timer
 * after the hand-out ran. So the second starts at a timer queued by that first timer: by then
 * the pass went on, however long the machine took between the two (a busy CPU, a slow
 * device). Started at the first timer, a gap longer than the hold let go of a failure the
 * boundary had not shown yet, and the rest of the pass sent the request again.
 *
 * Its limit: the second is counted from the first slice after the hand-out, not from the
 * last. A pass that yields again and again, with gaps adding up past the hold before the
 * boundary shows the error, can still send the request once more.
 */
function failedNow(): Moment {
  const failed: Moment = { moment, at: Infinity };
  starting++;
  setTimeout(() => void setTimeout(() => {
    failed.at = now();
    if (--starting) return;
    const waiting = onStarted;
    onStarted = [];
    for (const resolve of waiting) resolve();
  }, 0), 0);
  return failed;
}

/** What the user does that starts a new moment: what resets an error boundary or navigates. */
const INPUT = ['pointerdown', 'mousedown', 'touchstart', 'keydown', 'click', 'submit', 'popstate', 'hashchange'];
let listening = false;

/** Listens for input from the user once a failure is held, where there is a window. */
function listenForInput(): void {
  if (listening) return;
  listening = true;
  const target = (globalThis as { window?: { addEventListener?: (type: string, listener: () => void, options: object) => void } }).window;
  for (const type of INPUT) target?.addEventListener?.(type, nextMoment, { capture: true, passive: true });
}

/** Called by `QueryBoundary` when it retries: failures thrown before are asked for anew. */
export function boundaryRetried(): void {
  nextMoment();
}

/**
 * What an action threw, as an `Error`. Anything can be thrown: a value without a string
 * conversion (`Object.create(null)`), or a revoked proxy that throws on every look.
 */
function asError(thrown: unknown): Error {
  try {
    if (thrown instanceof Error) return thrown;
  } catch {
    // A proxy whose prototype cannot be read.
  }
  let text: string;
  try {
    text = String(thrown);
  } catch {
    try {
      text = Object.prototype.toString.call(thrown);
    } catch {
      text = 'a value that is not an Error';
    }
  }
  const error = new Error(text);
  (error as { cause?: unknown }).cause = thrown;
  return error;
}

export function createBindings(hooks: UrqlHooks): Bindings {
  if (hooks.isRendering) addRenderCheck(hooks.isRendering);
  const awaited = new WeakMap<Client, Map<number, Awaited>>();

  const roots = new WeakMap<object, Root>();
  /** Held call sites mounted, by client and request key (see `held` in `query`). */
  const holders = new WeakMap<Client, Map<number, number>>();
  const handed = new WeakMap<object, Handed>();
  /** The data of the last results with errors a query rendered, by client and request key (see `parentErrors`). */
  const withErrors = new WeakMap<Client, Map<number, { data: object; error: CombinedError; artifact: OperationArtifact; query: DocumentInput }>>();
  /** The data each query rendered last and the operation (its `context.tactiql.id`) that answered it, by client and request key (see `parentTag`). */
  const answeredWith = new WeakMap<Client, Map<number, { data: object; id: number }>>();

  /** The data call sites show for their previous arguments (`keepPrevious`), as received and as handed out, by client. */
  const staleShown = new WeakMap<Client, Map<QuerySite, readonly [object, unknown]>>();

  /** A result for exactly this request in urql's cache, read without sending anything. */
  const readCached = (client: Client, query: DocumentInput, variables: Record<string, unknown>, context: Partial<OperationContext>) => {
    const cached = readCache(client, query, variables, context);
    // What a cache has of a query in part is not in the cache (see `cachePartial`), nor the first
    // payloads of a response in parts it kept (`hasNext`: a stream torn down midway).
    return cached && cached.data != null && !cached.error && !cachePartial(cached) && !cached.hasNext ? cached : undefined;
  };

  /**
   * The first loads that went to an error boundary, by client and request, and when (see
   * `moment`). urql's hook hands the failure back to the renders after it (marked stale or
   * not) until a request replaces it: the renders of its moment throw it again, a render
   * after it asks for the request anew.
   */
  const thrownFor = new WeakMap<Client, Map<number, Moment & { error: CombinedError; data: boolean }>>();
  const thrown = (client: Client, key: number, failed: { error?: CombinedError | undefined; data?: unknown }) => {
    listenForInput();
    let byKey = thrownFor.get(client);
    if (!byKey) thrownFor.set(client, (byKey = new Map()));
    if (!byKey.has(key)) byKey.set(key, Object.assign(failedNow(), { error: failed.error!, data: failed.data != null }));
  };

  /**
   * The result for exactly this request, when the binding's own hook is still holding
   * on to the result of earlier variables, has none yet (outside Suspense mode), or
   * there is no hook. Suspends (throws a promise) until it is there; every call site
   * waiting for one request shares it.
   */
  /**
   * The names of the variables that differ (`arguments`, see reasons.ts), as urql's request key
   * tells them apart: an input object with its fields in another order is the same one.
   */
  const changedNames = (before: Record<string, unknown>, now: Record<string, unknown>): RequestCause['variables'] =>
    [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((name) => stringifyVariables(before[name]) !== stringifyVariables(now[name]));

  /** The data of a result, when it is an object (a query's always is). */
  const dataOf = (result: { data?: unknown }): object | undefined =>
    typeof result.data === 'object' && result.data !== null ? result.data : undefined;

  /** By client, by the boundary above (or none), by the promise a call site suspends on, its wrapper (see `orDirectivesChange`). */
  const suspendedOn = new WeakMap<Client, WeakMap<object, WeakMap<Promise<unknown>, Promise<unknown>>>>();
  /** The key of call sites with no boundary that renders them again (React, a plain `Suspense`). */
  const unbounded = {};

  /**
   * What a call site suspends on, settled too by the client's next `api.setDirectives()` and by
   * the next render of the boundary above (`hooks.useBoundary`): Preact renders a suspended
   * component again only once what it threw settles. A change of values while a request of the
   * previous ones is held must ask in the new ones at once, and so must a call site the boundary's
   * render gave new props (another key: the typeahead's next letter), not wait for the old request
   * (React renders it again on its own). One wrapper per request on its way and boundary, with one
   * listener each: the same request suspends on the same promise. Once the wrapper settled it is
   * let go, so a render that suspends again on the request still on its way (one the change left
   * as it was) gets a new one, not a settled promise that would render it again at once, and again.
   */
  const orDirectivesChange = (client: Client, waiting: Promise<unknown>, boundary?: BoundaryRenders): Promise<unknown> => {
    let byBoundary = suspendedOn.get(client);
    if (!byBoundary) suspendedOn.set(client, (byBoundary = new WeakMap()));
    let byPromise = byBoundary.get(boundary ?? unbounded);
    if (!byPromise) byBoundary.set(boundary ?? unbounded, (byPromise = new WeakMap()));
    const known = byPromise.get(waiting);
    if (known) return known;
    const each = byPromise;
    const wrapper = new Promise<unknown>((resolve) => {
      let stops: (() => void)[] = [];
      const settle = () => {
        for (const stop of stops) stop();
        stops = [];
        if (each.get(waiting) === wrapper) each.delete(waiting);
        resolve(undefined);
      };
      stops = [onDirectivesChange(client, settle), ...(boundary ? [boundary.onRender(settle)] : [])];
      waiting.then(settle, settle);
    });
    byPromise.set(waiting, wrapper);
    return wrapper;
  };

  /**
   * The boundary above the feed rendering now (see `hooks.useBoundary`), read as its hook takes
   * the client: what its first page suspends on, in the same render, is settled by that boundary.
   */
  let feedBoundary: BoundaryRenders | undefined;

  const awaitResult = (
    client: Client,
    query: DocumentInput,
    variables: Record<string, unknown>,
    key: number,
    context: Partial<OperationContext>,
    again = false,
    /** The operation's artifact when it has parts (see parts.ts), in the browser. */
    parts?: OperationArtifact,
    /** The query's artifact: the refetch rule says whether a mutation that settled meanwhile makes its answer older (see `stale` in optimistic.ts). */
    places?: OperationArtifact,
    /**
     * The call site's hook reads this request (it subscribes as the render commits): the read
     * of the cache below is a look ahead of it, no request of its own (see `peeking`). Outside
     * Suspense mode (Preact) the hook has no result for new variables yet; its own operation,
     * answered by the cache too, is the read.
     */
    hooked = false,
    /**
     * A feed's first page: data restored from the server's HTML answers it (`restoredBySsr`), its
     * refresh on its way. A query's call site gets that result from urql's hook; a feed has none.
     */
    restored = false,
  ): OperationResult => {
    // After the first fetch the cache usually has it; reading it does not hit the network.
    const cached = readCached(client, query, variables, hooked ? peeking(context) : context);
    if (cached) return cached;

    let requests = awaited.get(client);
    if (!requests) awaited.set(client, (requests = new Map()));
    let entry = requests.get(key);
    // A failure the hook threw instead (no render took it from here) is let go when the
    // hook's failure is (`again`).
    if (entry?.result?.error && (entry.failed ? released(entry.failed) : again)) {
      // Handed out in an earlier moment: the boundary was reset, or the tree mounted again.
      requests.delete(key);
      entry = undefined;
    }
    if (!entry) {
      const started: Awaited = { result: undefined, promise: undefined! };
      const patches = optimism.patches(client);
      const policy = requestPolicyOf(client, createRequest(query, variables), context.requestPolicy);
      // An operation with parts is answered by its first payload (see parts.ts). What a cache
      // hands out lacking a part (the first payloads urql's document cache kept of a response torn
      // down midway; Graphcache's read of what it has) is not one, and nothing more comes to it:
      // with no request of it on its way, the network is asked (`stale`, `parts`). A reader that
      // comes back shows at least what it showed when it left: the first part the cache kept,
      // with its <Later> pending, until the new response's first part replaces it.
      const read = parts && policy !== 'network-only' && !readingNow(client, key) ? readCache(client, query, variables, context) : undefined;
      const kept = !!parts && partsMissing(client, key, parts, read);
      if (kept && read && read.data != null && !read.error) {
        started.kept = { ...read, hasNext: true };
        askedAgain(client, key);
      }
      const later = (result: OperationResult) => partCame(client, key, result);
      const asked = kept
        ? because({ reason: 'stale', cause: { name: 'parts' } }, () => firstPart(client.query(query, variables, { ...context, requestPolicy: 'network-only' }), 'network-only', later))
        : parts
          ? firstPart(client.query(query, variables, context), policy, later, undefined, restored ? (result) => restoredBySsr(client, result) : undefined)
          : { promise: completeResult(client.query(query, variables, context), policy, undefined, restored ? (result) => restoredBySsr(client, result) : undefined), stop: undefined };
      started.stop = asked.stop;
      // Restored data answers as the request is subscribed to: the render shows it without suspending
      // (the hydrating render matches the server's HTML), and every render after it until the
      // answer is the entry's result.
      if (restored && 'now' in asked && asked.now) started.kept = asked.now;
      // The query's answer: not a cache's partial result (see `cachePartial`).
      started.promise = asked.promise
        .then(async (result: OperationResult | undefined) => {
          // Ended without a result: another reader of the request (urql's hook, unmounting or
          // suspending) tore it down, which ends every source of it. The next render asks again.
          if (result) {
            // As new as when it went to the network: the hook that shows it next gets it from
            // the cache, which says nothing of that (see `watch` in optimistic.ts).
            optimism.fetched(client, key, result);
            // A mutation (or event) that changed one of its types settled while it was on its
            // way: the answer may be older than that result, and the call site is no view yet
            // (it registers as it commits), so no overlay waits for newer data. The network
            // is asked once more before anything shows it, as `api.fetch` does.
            if (!result.error && result.data != null && optimism.patches(client) !== patches && optimism.outdated(client, key, context.additionalTypenames, result.data, places)) {
              const newer = await because({ reason: 'stale', cause: { name: 'patch' } }, () =>
                completeResult(client.query(query, variables, { ...context, requestPolicy: 'network-only' }), 'network-only'));
              if (newer) {
                optimism.fetched(client, key, newer);
                result = newer;
              }
            }
            started.result = carried(client, answerOf(result));
            if (!started.result.error) waitedFor(client, key);
          }
          else if (requests!.get(key) === started) requests!.delete(key);
        });
      requests.set(key, (entry = started));
    }
    if (!entry.result) {
      if (entry.kept) return entry.kept;
      throw entry.promise;
    }
    // Every render that asks for it gets the result until one of them commits. React
    // keeps no state of a component that suspends before it mounts: each retry starts
    // over and asks again, and so does every sibling under the same boundary. Handing
    // the result to the first one only would start the request over for the next one,
    // which suspends the boundary again, and so on without end.
    // A failure goes to the error boundary (with partial data too, unless the call site
    // asked for it), so nothing may commit it. The renders of this moment all see it; a
    // render after it asks again (see `moment`).
    if (entry.result.error && !entry.failed) {
      listenForInput();
      entry.failed = failedNow();
    }
    return entry.result;
  };

  /**
   * First loads still on their way, by client and request: how many patches the client had
   * seen when a render first waited for one (see `optimism.patches`).
   */
  const firstLoads = new WeakMap<Client, Map<number, number>>();
  const firstLoad = (client: Client, key: number) => {
    let byKey = firstLoads.get(client);
    if (!byKey) firstLoads.set(client, (byKey = new Map()));
    if (!byKey.has(key)) byKey.set(key, optimism.patches(client));
  };
  /** The requests `renew` sent, by client and request, with the data of the answer they replace. */
  const renewed = new WeakMap<Client, Map<number, { from: unknown; promise: Promise<void>; result: OperationResult | undefined }>>();

  /**
   * Whether a first load's answer is to be asked for again (see `renew`): it came from the
   * network, a patch of one of its types came after a render first waited for it, and it is
   * older than that patch. Asked once: the renewed answer stands for it from then on.
   */
  const renewing = (client: Client, key: number, result: OperationResult, context: Partial<OperationContext>, places?: OperationArtifact): boolean => {
    const entry = renewed.get(client)?.get(key);
    if (entry && entry.from === result.data) return true;
    const asked = firstLoads.get(client)?.get(key);
    firstLoads.get(client)?.delete(key);
    return asked !== undefined && !result.error && fromNetwork(result) && optimism.patches(client) !== asked &&
      optimism.outdated(client, key, context.additionalTypenames, result.data, places);
  };

  /**
   * A first load's answer from before a mutation (or event) that settled while it was on its
   * way: the call site is no view until it commits, so no overlay waits for newer data. The
   * network is asked once more (as `awaitResult` and `api.fetch` do), and the call site
   * suspends until that answer is in.
   */
  const renew = (client: Client, query: DocumentInput, variables: Record<string, unknown>, key: number, context: Partial<OperationContext>, from: unknown): OperationResult => {
    let byKey = renewed.get(client);
    if (!byKey) renewed.set(client, (byKey = new Map()));
    let entry = byKey.get(key);
    if (!entry || entry.from !== from) {
      const started = { from, promise: undefined! as Promise<void>, result: undefined as OperationResult | undefined };
      const requests = byKey;
      started.promise = because({ reason: 'stale', cause: { name: 'patch' } }, () =>
        completeResult(client.query(query, variables, { ...context, requestPolicy: 'network-only' }), 'network-only'))
        .then((result) => {
          if (result) {
            optimism.fetched(client, key, result);
            started.result = carried(client, result);
          } else if (requests.get(key) === started) requests.delete(key);
        });
      byKey.set(key, (entry = started));
    }
    if (!entry.result) throw entry.promise;
    return entry.result;
  };

  /**
   * Starts the request for a held call site's new variables without suspending, and renders
   * the call site again once it is in (see `held` in `query`).
   */
  const load = (client: Client, query: DocumentInput, variables: Record<string, unknown>, key: number, context: Partial<OperationContext>, site: QuerySite, artifact?: OperationArtifact) => {
    try {
      awaitResult(client, query, variables, key, context, false, undefined, artifact);
    } catch (thrown) {
      if (!(thrown instanceof Promise)) throw thrown;
      void thrown.then(site.update, site.update);
    }
  };

  /**
   * A mounted call site received a result of the request through its own hook or
   * subscription: the shared one is let go, and a render that asks after this starts the
   * request again (it is a reader that mounts later). Letting go when the first reader
   * commits instead would start it over for a reader under another Suspense boundary
   * that React or Preact retries a moment later. A request still running is kept.
   */
  const release = (client: Client, key: number) => {
    const requests = awaited.get(client);
    const entry = requests?.get(key);
    if (!entry?.result) return;
    requests!.delete(key);
    // A response in parts read here is let go of once another reader reads it (Preact's hook
    // subscribes after paint, and again as its effects run again): letting go before would tear
    // the stream down. Once the last call site of it unmounts, at once (see `partSite`).
    const stop = entry.stop;
    if (!stop) return;
    let byKey = lettingGo.get(client);
    if (!byKey) lettingGo.set(client, (byKey = new Map()));
    const waiting = byKey;
    const once = () => {
      if (waiting.get(key) === once) waiting.delete(key);
      stop();
    };
    waiting.set(key, once);
    whenRead(client, key, once);
  };

  /** Held call sites of a request with parts, by client and key: they hear of each part `awaitResult`'s reader reads. */
  const partHearers = new WeakMap<Client, Map<number, Set<(result: OperationResult) => void>>>();
  const hearParts = (client: Client, key: number, listener: (result: OperationResult) => void) => {
    let byKey = partHearers.get(client);
    if (!byKey) partHearers.set(client, (byKey = new Map()));
    let set = byKey.get(key);
    if (!set) byKey.set(key, (set = new Set()));
    set.add(listener);
    const own = set;
    return () => void own.delete(listener);
  };
  /**
   * What came after the first answer of a response in parts, read by `awaitResult`'s reader: a
   * call site without a hook of its own (held) hears of each part; the complete result is an
   * answer like any other (`carried` tells `onAnswer`'s listeners).
   */
  const partCame = (client: Client, key: number, result: OperationResult) => {
    const answer = carried(client, result);
    // A render after this (the call site may not have mounted yet) gets it.
    const entry = awaited.get(client)?.get(key);
    if (entry?.result && !pageError(answer.error)) entry.result = answer;
    if (!answer.hasNext) return;
    for (const listener of [...(partHearers.get(client)?.get(key) ?? [])]) listener(answer);
  };

  /** The readers of a response in parts `release` lets go of once another reads it, by client and key. */
  const lettingGo = new WeakMap<Client, Map<number, () => void>>();
  /** The call sites of a request with parts mounted now, by client and key. */
  const partSites = new WeakMap<Client, Map<number, number>>();

  /**
   * A call site of a request with parts mounted: the cleanup it returns lets go of the
   * response once the last one unmounted (a microtask later: React's StrictMode mounts again
   * at once). Its hook may not read it then (Preact's lets go between renders).
   */
  const partSite = (client: Client, key: number): (() => void) => {
    let byKey = partSites.get(client);
    if (!byKey) partSites.set(client, (byKey = new Map()));
    const sites = byKey;
    sites.set(key, (sites.get(key) ?? 0) + 1);
    return () => {
      const left = (sites.get(key) ?? 1) - 1;
      if (left) return void sites.set(key, left);
      sites.delete(key);
      queueMicrotask(() => {
        if (!sites.has(key)) lettingGo.get(client)?.get(key)?.();
      });
    };
  };

  /**
   * Every piece of data `startQuery()` and `startPages()` hand out passes here: the
   * development guard wraps it.
   */
  const handOut = (data: unknown, artifact: OperationArtifact, variables: Record<string, unknown>): unknown => guardData(data, artifact, variables);

  /** Remembers which call site showed a query's data, so `refetch` can find what to run again. */
  const remember = (value: unknown, data: unknown, site: QuerySite, request: Fetch) => {
    if (typeof data !== 'object' || data === null) return;
    let root = roots.get(data);
    if (!root) {
      root = { sites: new Set(), request };
      roots.set(data, root);
    }
    if (typeof value === 'object' && value !== null && value !== data) roots.set(value, root);
    root.sites.add(site);
  };

  /** The empty root of a skipped query: `refetch` of it has nothing to run. */
  const rememberSkipped = (value: unknown) => {
    if (typeof value === 'object' && value !== null && !roots.has(value)) roots.set(value, { sites: new Set(), request: undefined });
  };

  const useLayoutEffect = hooks.useLayoutEffect ?? hooks.useEffect;

  /** What feeds are given of these bindings; the feeds themselves are made the first time one starts (see features.ts). */
  const pagesHost: PagesHost = {
    useClient: (entry) => {
      const client = hooks.useClient(entry);
      // Before the first page's read: what tells restored data (`restoredBySsr`) and a refresh (`isRefreshing`) apart.
      tagRequests(client);
      feedBoundary = hooks.useBoundary?.();
      return client;
    },
    useState: hooks.useState,
    useEffect: hooks.useEffect,
    useLayoutEffect,
    awaitResult: (client, query, variables, key, context, parts) => {
      try {
        return awaitResult(client, query, variables, key, context, false, parts, undefined, false, true);
      } catch (waiting) {
        // A feed's first page, as a query's (see `orDirectivesChange`).
        throw waiting instanceof Promise ? orDirectivesChange(client, waiting, feedBoundary) : waiting;
      }
    },
    release,
    held: (client, key, listener) => {
      const latest = awaited.get(client)?.get(key)?.result;
      const stopAnswers = onAnswer(client, key, listener);
      const stopParts = hearParts(client, key, listener);
      return { latest, stop: () => { stopParts(); stopAnswers(); } };
    },
    handOut,
    queryContext: (client, artifact) => queryContext(client, artifact),
    toDocument: (artifact) => toDocument(artifact),
    skipped: skippedBy,
    sameShape,
    useHydrating: hooks.useHydrating,
    parentStale(client, object) {
      for (const [data, patched] of staleShown.get(client)?.values() ?? []) {
        if (optimism.pathIn(data, object) || optimism.pathIn(patched, object)) return true;
      }
      return false;
    },
    parentErrors(client, object, list) {
      for (const failed of withErrors.get(client)?.values() ?? []) {
        const path = optimism.pathIn(failed.data, object);
        if (!path) continue;
        const inside = failed.error.graphQLErrors.filter((entry) =>
          entry.path && entry.path.length > path.length && path.every((step, index) => entry.path![index] === step) && entry.path[path.length] === list);
        if (!inside.length) return undefined;
        const error = new CombinedError({ graphQLErrors: inside, response: failed.error.response });
        return { error: queryError(failed.artifact, failed.query, error), entries: errorEntries(failed.query, error) };
      }
      return undefined;
    },
    parentTag(client, object) {
      for (const { data, id } of answeredWith.get(client)?.values() ?? []) if (optimism.pathIn(data, object)) return id;
      return undefined;
    },
  };
  /** The feeds of these bindings, once one started: none started, none to look for in `refetch` and the others. */
  let pages: ReturnType<typeof createPages> | undefined;
  const startedPages = (): ReturnType<typeof createPages> => {
    if (pages) return pages;
    if (!features.pages) throw notInstalled('startPages()', '@tactiql/runtime/feeds', 'installFeeds()');
    return (pages = features.pages(pagesHost));
  };

  /** Refetches running, by client and request key: with the client's tick at the call (see ledger.ts). */
  const running = new WeakMap<Client, Map<number, { readonly promise: Promise<void>; readonly at: number }>>();

  /**
   * Runs a request again; resolves once the fresh (not stale) result from the network is
   * in, to a request sent after this client's last write (a mutation sent or settled) as
   * of the call. A refetch of a request that is being refetched already shares that one, and
   * a `network-only` one shares any request of the key on its way (a poll, the cache asking
   * again, another reader's fetch), as long as it was called or sent after that write: it
   * takes that answer and sends nothing, whatever urql would do (it sends one more for a key
   * whose last result it handed out again as stale). Otherwise it sends its own (see
   * ledger.ts: urql forwards it although it has the key on its way), and the earlier
   * answer, when it comes after, is dropped. urql hands every result for the key to
   * everyone waiting for it, so a cache read that another render starts meanwhile reaches
   * this one too: it is not the answer.
   */
  const execute = (request: Fetch, requestPolicy: NonNullable<RefetchOptions['requestPolicy']>, now = false): Promise<void> => {
    let byKey = running.get(request.client);
    if (!byKey) running.set(request.client, (byKey = new Map()));
    const since = lastWrite(request.client);
    const known = byKey.get(request.key);
    if (known && known.at >= since) return known.promise;
    const onItsWay = requestPolicy === 'network-only' && !now ? answerOnItsWay(request.client, request.key) : undefined;
    // Sent now when nothing is on its way, with the caller's reason; after, when urql let go
    // of the request on its way before its answer.
    const why = currentReason();
    const answer = onItsWay
      ? onItsWay.then((shared) => (shared ? carried(request.client, shared) : why ? because(why, () => ask(request, requestPolicy, since)) : ask(request, requestPolicy, since)))
      : ask(request, requestPolicy, since);
    const promise: Promise<void> = answer
      .then((result) => {
        // The hook that shows it may not be subscribed yet; the overlays learn it was answered.
        optimism.answered(request.client, request.key, result);
        if (result.error) throw queryError(request.artifact, request.query, result.error);
      })
      .finally(() => {
        if (byKey.get(request.key)?.promise === promise) byKey.delete(request.key);
      });
    byKey.set(request.key, { promise, at: tickNow(request.client) });
    return promise;
  };
  /** Sends the request; resolves with the fresh result from the network to a request sent after `since` (see `execute`). */
  const ask = (request: Fetch, requestPolicy: NonNullable<RefetchOptions['requestPolicy']>, since: number): Promise<OperationResult> =>
    new Promise<OperationResult>((resolve) => {
      let done = false;
      const subscription = request.client
        .query(request.query, request.variables, { ...request.context, requestPolicy })
        .subscribe((answer) => {
          const result = carried(request.client, answer);
          if (done || result.stale || result.hasNext || !fromNetwork(result) || !answeredSince(request.client, result, since)) return;
          done = true;
          resolve(result);
          // Subscribing can deliver a result synchronously, before `subscription` is set.
          queueMicrotask(() => subscription.unsubscribe());
        });
    });

  /**
   * `pollInterval`: refetches the call site's committed request every `interval`
   * milliseconds while it is mounted and the page is visible, one refetch at a time,
   * keeping the data on screen when one fails. When the page becomes visible again after
   * an interval passed, it refetches at once. Starts over when `deps` change.
   */
  const poll = (site: QuerySite, interval: number | undefined, deps: readonly unknown[]) => {
    hooks.useEffect(() => {
      if (!interval || interval <= 0 || !Number.isFinite(interval)) return () => {};
      const doc = typeof document === 'undefined' ? undefined : (document as { visibilityState?: string; addEventListener?: Function; removeEventListener?: Function });
      const visible = () => doc?.visibilityState !== 'hidden';
      let timer: ReturnType<typeof setTimeout> | undefined;
      let busy = false;
      let stopped = false;
      let last = now();
      const schedule = (delay: number) => {
        if (stopped || busy || timer !== undefined) return;
        timer = setTimeout(tick, Math.max(0, delay));
      };
      const tick = () => {
        timer = undefined;
        // A hidden page waits; becoming visible resumes it.
        if (stopped || !visible()) return;
        const request = site.request;
        // Off the screen (a commit removed or hid it): no poll until it shows again.
        if (!request || !site.live) return schedule(interval);
        busy = true;
        last = now();
        because({ reason: 'refetch', cause: { name: 'poll' } }, () => execute(request, 'network-only'))
          .catch(() => {})
          .finally(() => {
            busy = false;
            schedule(interval - (now() - last));
          });
      };
      const onVisibility = () => {
        if (!visible() || busy) return;
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        schedule(interval - (now() - last));
      };
      doc?.addEventListener?.('visibilitychange', onVisibility);
      schedule(interval);
      return () => {
        stopped = true;
        if (timer !== undefined) clearTimeout(timer);
        doc?.removeEventListener?.('visibilitychange', onVisibility);
      };
    }, [site, interval, ...deps]);
  };

  const subscribe: SubscriptionExecutor = (artifact, field, variables = NO_VARIABLES, reducerOrOptions, options) => {
    if (!artifact || field === undefined) notCompiled('startSubscription');
    const reducer = typeof reducerOrOptions === 'function' ? reducerOrOptions : undefined;
    if (!reducer && reducerOrOptions !== undefined) options = reducerOrOptions as SubscriptionOptions | undefined;
    const client = hooks.useClient('startSubscription');
    // The client's values of the config's operation directives (or the call's own): sent, and in the request's key.
    variables = sentWith(client, artifact, variables, callDirectives(options));
    // api.setDirectives(): rendered again, the subscription is started over in the new values.
    const [, setDirectivesHeard] = hooks.useState(() => 0);
    const seen = directivesSeen(client);
    hooks.useEffect(() => onDirectivesChange(client, () => setDirectivesHeard((heard) => heard + 1), seen), [client]);
    const request = createRequest(toDocument(artifact), variables);
    const pause = !!options?.pause;
    const context = options?.context;

    const [site] = hooks.useState<CallSite>(() => ({ open: undefined, field, reducer }));
    site.field = field;
    site.reducer = reducer;
    const refetch = options?.refetch;
    const insert = options?.insert;
    const remove = options?.remove;
    const [state, setState] = hooks.useState<Received>(() => NOTHING_RECEIVED);

    hooks.useEffect(() => {
      if (pause) return () => {};
      const stream: Stream = { client, key: request.key, context, refetch, lists: { insert, remove, overlays: new Map() } };
      site.open = stream;
      let previous: OperationResult | undefined;
      // Logged `mount` (reasons.ts): the component subscribes because it rendered; one the code
      // starts itself (`api.subscription`) is a `call`.
      const subscription = client.executeSubscription(request, context).subscribe((result) => {
        // A stream that was closed can still deliver what was already on its way.
        if (site.open !== stream) return;
        // The stream ended: urql hands out the last event again, which the reducer must not fold twice.
        if (completes(result, previous)) return;
        const answer = eventOf(result, previous);
        previous = result;
        // Its objects patch what is on screen, as a mutation's result does.
        if (!answer.error) {
          because({ reason: 'subscription', cause: { name: artifact.name }, after: tagOf(result.operation)?.id }, () => optimism.event(client, artifact, answer.data, stream.refetch, stream.lists, contextOf(result.operation?.query, result.operation?.variables)));
        }
        setState((current) => {
          if (site.open !== stream) return current;
          const base = current.stream === stream ? current : { stream, received: false };
          if (answer.error) return { ...base, error: answer.error };
          const event = guardData(answer.data as Record<string, unknown>, artifact, variables)[site.field];
          const value = site.reducer ? site.reducer(base.received ? base.value : undefined, event) : event;
          return { stream, received: true, value };
        });
      });
      return () => {
        if (site.open === stream) site.open = undefined;
        subscription.unsubscribe();
      };
    }, [client, request.key, pause, context]);
    // A commit that shows the open stream (the same variables) gives it this render's option.
    useLayoutEffect(() => {
      const open = site.open;
      if (open && open.client === client && open.key === request.key && open.context === context) {
        open.refetch = refetch;
        open.lists.insert = insert;
        open.lists.remove = remove;
      }
      return () => {};
    }, [site, client, request.key, context, refetch, insert, remove]);

    // Until the effect opens the stream for what this render asks for, what was
    // received belongs to another stream (other variables, or before a pause).
    const { stream } = state;
    if (pause || !stream || stream !== site.open) return undefined;
    if (stream.client !== client || stream.key !== request.key || stream.context !== context) return undefined;
    if (state.error) throw state.error;
    return state.received ? state.value : undefined;
  };
  const subscriptionExecutor = guardUncompiled(subscribe, 'startSubscription');

  /**
   * The runtime of a `startQuery()` call site: the request, the result of these variables
   * (suspending until it is in), and the data handed out. `read` is a definition's
   * callback, given the data: its result is what the call returns.
   */
  const query = (
    artifact: OperationArtifact,
    variables: Record<string, unknown>,
    options: QueryOptions | undefined,
    read?: (data: unknown) => unknown,
    handle?: object,
  ): unknown => {
    const client = hooks.useClient('startQuery');
    // The boundary above, which renders this call site again with new props while it suspends.
    const boundary = hooks.useBoundary?.();
    // The client's values of the config's operation directives (or the call's own): sent, and in the request's key.
    variables = sentWith(client, artifact, variables, callDirectives(options));
    const query = toDocument(artifact);
    const partial = !!options?.partial;
    const keep = !!options?.keepPrevious;
    // Its response arrives in parts (`@defer`, see parts.ts).
    // A response in parts shows its first part in the browser, and on a server whose renderer
    // streams (`connect({ stream: true })`): its `<Later>` suspends there until the part came,
    // and the HTML of the part follows the rest of the page's. Any other server renders the
    // HTML from the complete result (and `<Hydrate>` sends that), so the browser hydrates all of it.
    const parts = !!artifact.parts?.length && (typeof window !== 'undefined' || (!!hooks.streamsOnServer && streams(client)));
    if (!parts && artifact.parts?.length && !hooks.streamsOnServer && !saidNoStream && process.env.NODE_ENV !== 'production' && streams(client)) {
      saidNoStream = true;
      console.warn(
        `tactiql: ${artifact.name} is rendered on the server by Preact, whose render renders the complete result: Preact has no ` +
          '<Hydrate> yet to send each part with its HTML, so the api\'s stream: true is for React only. Remove it from the api ' +
          'this Preact render uses (api.fetch and api.preload there would answer with a first part).',
      );
    }
    // A part that failed is its `<Later>`'s wherever the `<Later>` can show it in place: in the
    // browser, and on React's server, which renders the fallback inside the `Suspense` (a server
    // has no error boundaries) also when it renders the complete result. The page stays. Not in
    // a render whose output serves other visitors (a prerender, a `'use cache'` scope): a cache
    // keeps no failure, so the query fails there as before.
    const partsOwnErrors = parts || (!!artifact.parts?.length && !!hooks.streamsOnServer && !sharedRender(currentRender()));
    // Seen from its first payload on (what Graphcache says of `hasNext` is not enough, see parts.ts).
    if (parts) followParts(client);
    const skipped = skippedBy(artifact, variables);
    const requested = createRequest(query, variables);
    const { key } = requested;
    const [, setVersion] = hooks.useState(() => 0);
    const hydratingHTML = hooks.useHydrating?.() ?? false;
    const [owner] = hooks.useState<QueryOwner>(() => ({ byClient: new Map(), current: undefined }));
    let created = owner.byClient.get(client);
    if (!created) {
      // Only a call site's first render can hydrate: under another client it is not mounting.
      const mounting = !owner.current && !owner.byClient.size;
      created = {
        owner,
        live: false,
        request: undefined,
        good: undefined,
        shown: undefined,
        empty: undefined,
        last: undefined,
        loading: false,
        refreshing: false,
        // Hydrating: no query committed on the client yet, or a <Hydrate> restored this one's result.
        hydrating: mounting && (!committed.has(client) || isRestored(client, key, hydratingHTML)) ? key : undefined,
        handed: undefined,
        update: () => setVersion((version) => version + 1),
        heard: undefined,
      };
      owner.byClient.set(client, created);
    }
    const site = created;
    // api.setDirectives(): rendered again, the call site asks in the new values.
    const seen = directivesSeen(client);
    hooks.useEffect(() => onDirectivesChange(client, site.update, seen), [client, site]);
    tagRequests(client);
    checkSessionClient(client, artifact.name);
    // Why this render starts a request, if it does: the call site showed other variables, or nothing yet.
    const before = site.shown ?? site.good;
    const why = before && before.key !== key
      ? (() => {
          const changed = changedNames(before.variables, variables);
          return { reason: changedBy(artifact, changed), cause: { name: artifact.name, variables: changed } };
        })()
      : { reason: 'mount' as const, cause: { name: artifact.name } };
    useLayoutEffect(() => {
      owner.current = site;
      for (const other of owner.byClient.keys()) if (other !== client) owner.byClient.delete(other);
      return () => {};
    }, [owner, site]);
    if (site.hydrating !== key) site.hydrating = undefined;
    // The first render after a preload of this request on this client reads what the
    // preload brought, whatever the policy (the call's or the client's): requesting it again
    // would wait for the network a second time. After a preload that failed it asks again,
    // whatever the policy: the cache may hold the failure. Once that render commits the
    // preload is used, whatever its policy; this call site keeps the policy it chose while it
    // shows this request on this client.
    const [shot] = hooks.useState(() => ({
      client: undefined as Client | undefined,
      key: undefined as number | undefined,
      policy: undefined as 'network-only' | 'cache-first' | undefined,
    }));
    let override: 'network-only' | 'cache-first' | undefined = skipped ? undefined : shot.client === client && shot.key === key ? shot.policy : undefined;
    let preload: 'ready' | 'failed' | undefined;
    // The render this one follows waited for the request: it reads what came in (see `waited`).
    const fresh = !override && !skipped && justWaited(client, key);
    if (!override && !skipped) {
      preload = preloaded(client, key) ?? (fresh ? 'ready' : undefined);
      if (!preload) warnPreloadMismatch(client, artifact, key, variables);
      if (preload === 'failed') override = 'network-only';
      else if (preload === 'ready') {
        const policy = requestPolicyOf(client, requested, options?.requestPolicy);
        if (policy === 'network-only' || policy === 'cache-and-network') override = 'cache-first';
      }
    }
    // Hydrating, the data the server rendered with is used as it is: whatever the policy, the
    // call's or the client's default, the first render reads the cache first. Without server
    // rendering the cache is empty at that point, so the query is sent either way. The policy
    // applies to the next request of the call site: new variables, a remount, a refetch.
    let policy = override ?? options?.requestPolicy;
    if (!override && site.hydrating !== undefined && !skipped && NETWORK_POLICIES.has(policy ?? requestPolicyOf(client, requested, undefined))) policy = 'cache-first';
    // Without a cache, urql sends a request each time something subscribes to it: the hook,
    // subscribing as the render commits, would ask again for what the render just received.
    // The call site holds the result itself instead, and hears of later ones (see `held`).
    const held = !skipped && (policy ?? requestPolicyOf(client, requested, undefined)) === 'cache-first' && cacheless(client, query, variables);
    // With `keepPrevious` urql's hook must not suspend for new variables: the call site
    // decides, and suspends itself (`awaitResult`) only when the previous data cannot stay.
    // An operation in parts neither: urql's Suspense hook reads a response it suspended on to its
    // end, also once the call site unmounted, when the first payload came after the render that
    // subscribed. The call site suspends on its own reader (`firstPart`), which lets go once the
    // hook reads: the response ends with the call site's last reader.
    const context = queryContext(client, artifact, policy, keep || parts ? false : (hooks.suspense ?? true));
    useLayoutEffect(() => {
      if (preload) consumePreload(client, key);
      if (fresh) mountedWith(client, key);
      shot.client = override ? client : undefined;
      shot.key = override ? key : undefined;
      shot.policy = override;
      return () => {};
    }, [client, key, override, preload, fresh]);
    // A failed first load held (see `moment`) is thrown again without asking: urql's hook lets
    // go of a failure it handed out a microtask later, and a render that starts over (React
    // restarts one another update interrupts, keeping nothing of a component that never
    // mounted) would subscribe again, and send the request again, before the boundary shows it.
    // A call site showing partial data shows one that has data instead.
    const holding = skipped ? undefined : thrownFor.get(client)?.get(key);
    const holds = !!holding && !released(holding) && !(partial && holding.data);
    // A skipped query keeps its hook, paused: hooks are called in the same order every render.
    let hooked: ReturnType<typeof hooks.useQuery>[0];
    try {
      [hooked] = because(why, () => hooks.useQuery({ query, variables, context, pause: skipped || held || holds }));
    } catch (thrown) {
      // urql's hook suspends on the request (React): the render that mounts once it is in reads it (see `waited`).
      if (thrown instanceof Promise) {
        void thrown.then((result?: OperationResult) => result?.operation?.key === key && !result.error && result.data != null && waitedFor(client, key), () => {});
        // A first load on its way: what it answers may be older than a mutation that settles meanwhile (see `renew`).
        firstLoad(client, key);
      }
      throw thrown;
    }
    if (holds) throw queryError(artifact, query, holding.error);
    // urql's hook carries what it held over to a new client, the result of the previous one
    // merged in (its data, its operation) until the new client answers: not this client's.
    const hookedOwn = hooked.operation && (clientOf(hooked.operation) ?? client) !== client ? PAUSED : hooked;
    // Held: what the call site heard of last, or what the request it sent brought.
    const mine = held ? (site.heard?.operation.key === key ? site.heard : (awaited.get(client)?.get(key)?.result ?? PAUSED)) : hookedOwn;
    // A `cache-only` read of the same request that missed answers nothing this call site asked:
    // urql hands it to every reader of the request (see `readCache`). The call site goes on as
    // it would without a result: what it had, or it waits for one.
    const answer = missedElsewhere(mine, policy ?? requestPolicyOf(client, requested, undefined)) ? PAUSED : mine;
    // A cache that kept the data of a result with errors hands them out again (see `carried`).
    const result = (answer.operation ? carried(client, answer as OperationResult) : answer) as typeof hooked;
    const request: Fetch | undefined = skipped ? undefined : { artifact, client, query, variables, key, context };
    // `refetch` acts on what is on screen: the request is registered when the render commits.
    useLayoutEffect(() => {
      committed.add(client);
      site.live = true;
      site.request = request;
      // A holder of its request's key until the passive cleanup lets go of its query (below).
      const holder = request ? holderOf(site, client, request.key) : undefined;
      if (holder) {
        holder.live = true;
        // Shown again (a boundary that hid it shows it): what was kept back while it was off the screen is asked.
        shownAgain(client, holder.request.key, sentWhenShown);
      }
      // Off the screen from this commit on, or its variables changed: an ask again of the key is
      // kept back until the passive cleanup lets go of its query (see `holdOnScreen`), or until it shows again.
      return () => {
        site.live = false;
        if (holder) holder.live = false;
      };
    }, [site, client, query, key, context, skipped]);
    hooks.useEffect(() => {
      if (skipped) return () => {};
      holderOf(site, client, key);
      return () => letGoOfKey(site, client, key);
    }, [site, client, key, skipped]);
    // Mounted call sites register for optimistic updates as they commit.
    useLayoutEffect(
      () =>
        optimism.watch(client, {
          typenames: artifact.typenames,
          // What a mutation's result must carry for the query not to be asked again (see refetch-rule.ts).
          places: artifact,
          shown: () => (site.shown ? [[site.shown.key, site.shown.data] as const] : []),
          // A refetch of ours is on its way even when the binding did not render its stale result.
          loading: (key) => site.loading || !!running.get(client)?.has(key),
          // `keepPrevious`: the request on screen loads while the previous arguments' data shows.
          replacing: () => (site.request && site.shown && site.request.key !== site.shown.key ? [site.request.key] : []),
          // A response still arriving in parts (`<Later>`): an event's insert waits for its list there.
          coming: () => (site.shown?.open ? [site.shown.key] : []),
          changed: () => {
            const shown = site.shown;
            if (shown && optimism.patch(client, shown.key, shown.data, artifact.nullable) !== site.handed) site.update();
          },
          reexecute: () => becauseUnless({ reason: 'stale', cause: { name: 'patch' } }, () => {
            const request = site.request;
            if (!request) return false;
            void answerOrAsk(request.client, request.key, () => networkAnswer(request.client.query(request.query, request.variables, { ...request.context, requestPolicy: 'network-only' })))
              .then((result) => optimism.answered(request.client, request.key, carried(request.client, result)));
            return true;
          }),
        }),
      [site, client],
    );
    useLayoutEffect(() => {
      // Held, the result is not the hook's: it is let go with the last held call site (see above).
      if (!held && result.operation?.key === key && !result.stale && !result.fetching) release(client, key);
      return () => {};
    }, [result]);
    poll(site, options?.pollInterval, [client, key, skipped]);
    if (!skipped && result.operation?.key === key && result !== site.last) {
      // Optimistic overlays let go by which request a result answers, so they see each one.
      site.last = result;
      site.loading = !!(result.stale || result.fetching);
      optimism.received(client, key, result);
    }

    if (skipped) {
      // Every root field is excluded: nothing is sent, and the root holds nothing. What
      // the call site had is let go, so asking again later is a first load.
      site.good = undefined;
      const empty = (site.empty ??= Object.freeze({ __typename: artifact.skip!.root }));
      // As many dependencies as the effect of a call site that is sent (`[site, good, stale]`, below).
      useLayoutEffect(() => {
        site.shown = undefined;
        return () => {};
      }, [site, empty, false]);
      // In place of the hold of a call site that is sent (below): the same hooks in the same order.
      useLayoutEffect(() => () => {}, [site, client, key, held, parts]);
      const value = handOut(empty, artifact, variables);
      handed.set(value as object, NOT_STALE);
      rememberSkipped(value);
      if (!read) return value;
      // A definition reads the empty root: its reads are under the conditions that excluded them.
      const returned = read(value);
      rememberSkipped(returned);
      if (handle) {
        handed.set(handle, NOT_STALE);
        rememberSkipped(handle);
      }
      return returned;
    }

    // What this call site received for these variables: the last render's, or what is on
    // screen when a render for other variables (a pending transition) came in between.
    const had = site.good?.key === key ? site.good : site.shown?.key === key ? site.shown : undefined;
    // A first load that fails throws to the error boundary; with `partial`, one with data shows it.
    // An operation with parts: the errors its parts brought are their `<Later>`'s, not the page's (parts.ts).
    const own = (failed: { error?: CombinedError | undefined }) => (partsOwnErrors ? pageError(failed.error) : failed.error);
    const fails = (failed: { error?: CombinedError | undefined; data?: unknown }) => !!own(failed) && (failed.data == null || !partial);
    /** Errors under a part: its `<Later>`'s on a first load, a failure of any later answer (see below). */
    const partsFailed = (failed: { error?: CombinedError | undefined }) => !!failed.error?.graphQLErrors.some(isPartError);
    let good: Snapshot;
    let stale = false;
    const snapshot = (from: { error?: CombinedError | undefined; hasNext?: boolean }, data: object): Snapshot => ({
      key,
      data,
      variables,
      errors: partial ? errorEntries(query, from.error) : NO_ERRORS,
      error: from.error,
      open: !!from.hasNext,
    });
    const failing = !had && result.operation?.key === key && fails(result);
    const last = failing ? thrownFor.get(client)?.get(key) : undefined;
    // Thrown in this moment: thrown again. In an earlier one: asked anew (see `moment`).
    const again = last !== undefined && released(last);
    if (again) thrownFor.get(client)!.delete(key);
    // A result of the hook without data or an error is no answer (between requests): it
    // counts as one for other variables, so what the call site had stays, or the request's
    // own answer is awaited. Every snapshot below has data (see `Snapshot`).
    // So is what a cache has of the query in part, unless the call site shows partial data.
    // A response in parts (`hasNext`) answers only a first load of an operation with parts, from
    // the network, in the browser (see parts.ts): a refetch, a poll, a re-ask after a mutation,
    // new arguments with `keepPrevious` and a server's render show what they bring once complete.
    const inParts = result.operation?.key === key && !!result.hasNext;
    // A first part a server sent (`stream: true`) is one too, though the client's cache hands it out:
    // also to a reader that left and came back, or whose variables came back, while its rest is on
    // its way (the cache's read of it until the rest comes, `restComing`). It shows what it showed.
    const restHeld = inParts && restComing(client, key);
    const firstPart = inParts && parts && (result.operation!.context.meta?.cacheOutcome !== 'hit' || isRestoredPart(result) || restHeld) && (!had || !!had.open) && !(keep && !had && (site.good ?? site.shown));
    // Graphcache reads a response in parts that ended without a part as `partial` (the part's
    // fields missing): all of it that comes, an answer (its <Later> says the part did not arrive).
    const ended = !!parts && cachePartial(result) && result.operation?.key === key && partsEnded(client, key);
    // Graphcache reads a first part whose rest is on its way as `partial` (the part's fields missing).
    const answered = result.operation?.key === key && (result.data != null || !!result.error) && (partial || !cachePartial(result) || ended || (firstPart && restHeld)) && (!inParts || firstPart);
    if (!answered && had) {
      // Rendered again before the hook caught up (it does once the render commits): the
      // result this call site already received. `awaitResult` hands a result over once,
      // and another call site waiting for the same request may have taken it since; asking
      // again would start the request over, and then that call site the same.
      good = had;
    } else if (!answered || (failing && (again || (last === undefined && result.stale)))) {
      // A failure handed back after a retry: urql replays it to every new reader while its
      // hook holds it, so the request is asked for on the network.
      // A first load on its way: what it answers may be older than a mutation that settles meanwhile.
      if (!answered && !had) firstLoad(client, key);
      const previous = site.good ?? site.shown;
      // A look at the cache ahead of the call site's hook, which reads the request as the render
      // commits (see `peeking`); a held call site has no hook, its read is its own.
      const cached = keep && previous && sameShape(artifact, previous.variables, variables) ? readCached(client, query, variables, held ? context : peeking(context)) : undefined;
      if (keep && previous && !cached && sameShape(artifact, previous.variables, variables)) {
        // `keepPrevious`: the data of the previous variables stays while urql's hook loads
        // these. It has the same shape (no condition differs), so the reads find their fields.
        // A held call site has no hook loading them: it sends the request itself.
        if (held) because(why, () => load(client, query, variables, key, context, site, artifact));
        good = previous;
        stale = true;
      } else {
        // A binding can hand back the previous result while new variables load. Its shape
        // belongs to those earlier variables (an @include may have been off), so the reads
        // this render makes could be missing from it: wait for the right result instead.
        // Outside Suspense mode the hook has no result at all until the request is in.
        // A failure handed out again, marked stale, is the failure of an earlier mount (the
        // error boundary was reset): urql's hook ends the request it stands for, so wait for one.
        let awaitedResult: OperationResult;
        try {
          awaitedResult = cached ?? because(again ? { reason: 'refetch', cause: { name: 'retry' } } : why, () =>
            awaitResult(client, query, variables, key, again ? { ...context, requestPolicy: 'network-only' } : context, again, parts ? artifact : undefined, artifact, !held));
        } catch (waiting) {
          throw waiting instanceof Promise ? orDirectivesChange(client, waiting, boundary) : waiting;
        }
        const data = dataOf(awaitedResult);
        if (fails(awaitedResult) || !data) {
          thrown(client, key, awaitedResult);
          throw queryError(artifact, query, own(awaitedResult) ?? awaitedResult.error!);
        }
        good = snapshot(awaitedResult, data);
      }
    } else if ((own(result) || (parts && !had?.open && partsFailed(result) && !partGiven(result))) && had && (result.data == null || !partial || result.data === had.data)) {
      // A refresh that failed, wholly or in part (a field's resolver threw), keeps what is
      // on screen; with `partial`, only one without data does. A part that failed fails a
      // refresh too (a refetch, a poll, a re-ask): the part on screen came complete, and an
      // answer never replaces it with less. Its `<Later>` falls back only for a part that was
      // never in: on a first load, while what is on screen is still that response's (`open`).
      // A part's retry gives the query what it had with that part in (`partGiven`): never less,
      // though another part is still failed.
      good = had;
    } else if (fails(result)) {
      // A first load that failed goes to the error boundary, also with partial data.
      thrown(client, key, result);
      throw queryError(artifact, query, own(result) ?? result.error!);
    } else if (!had && renewing(client, key, result as OperationResult, context, artifact)) {
      // A first load answered with data from before a mutation that settled meanwhile.
      // With `keepPrevious`, the previous variables' data stays on screen while it is asked
      // again: the call site renders once the renewed answer is in, and never falls back.
      const previous = site.good ?? site.shown;
      const keeping = keep && previous && sameShape(artifact, previous.variables, variables) ? previous : undefined;
      let newer: OperationResult | undefined;
      try {
        newer = renew(client, query, variables, key, context, result.data);
      } catch (waiting) {
        if (!keeping || !(waiting instanceof Promise)) throw waiting;
        void waiting.then(site.update, site.update);
      }
      if (!newer) {
        good = keeping!;
        stale = true;
      } else {
        const data = dataOf(newer);
        if (fails(newer) || !data) {
          thrown(client, key, newer);
          throw queryError(artifact, query, own(newer) ?? newer.error!);
        }
        good = snapshot(newer, data);
      }
    } else {
      const data = dataOf(result)!;
      good = had && had.data === data && !!had.open === !!result.hasNext ? had : snapshot(result, data);
      thrownFor.get(client)?.delete(key);
      const id = tagOf(result.operation)?.id;
      if (id !== undefined) {
        let byKey = answeredWith.get(client);
        if (!byKey) answeredWith.set(client, (byKey = new Map()));
        byKey.set(key, { data, id });
      }
    }
    site.good = good;
    // Data that came with errors: a nested feed whose page one is part of it reports those in its list.
    let failures = withErrors.get(client);
    if (good.error && typeof good.data === 'object' && good.data !== null) {
      if (!failures) withErrors.set(client, (failures = new Map()));
      failures.set(key, { data: good.data, error: good.error, artifact, query });
    } else failures?.delete(key);
    useLayoutEffect(() => {
      const before = site.shown?.key;
      site.shown = good;
      // The call site shows another request now: overlays held over the one before may go (rule 3).
      if (before !== undefined && before !== good.key) optimism.moved(client);
      // `isRefreshing`: rendered again when a request asking again for what it shows goes out or is
      // in, though urql's hook has nothing new to hand out (a held call site, a key already stale).
      if (stale) return () => {};
      const shownKey = good.key;
      return watchRefreshing(client, shownKey, () => {
        if (refreshingKey(client, shownKey) !== site.refreshing) site.update();
      });
    }, [site, good, stale]);
    // What a held call site rendered of the request `awaitResult` reads (see `partCame`).
    const rendered = held ? awaited.get(client)?.get(key)?.result : undefined;
    useLayoutEffect(() => {
      const unmounted = parts ? partSite(client, key) : undefined;
      if (!held) return () => unmounted?.();
      // The result the request brought stays shared while a held call site shows it: another
      // reader that mounts meanwhile (under another Suspense boundary, a sibling that mounts
      // later) reads it, as it would read a cache. The last one to let go lets it go: mounting
      // after that asks again, as a client without a cache does. Registered once the render
      // has its data: Preact runs the effects of a render that suspended, and never cleans them up.
      let byKey = holders.get(client);
      if (!byKey) holders.set(client, (byKey = new Map()));
      byKey.set(key, (byKey.get(key) ?? 0) + 1);
      const heard = (answer: OperationResult) => {
        site.heard = answer;
        // A later answer is what a reader that mounts now reads; a failure keeps what it had.
        const entry = awaited.get(client)?.get(key);
        if (entry?.result && !(parts ? pageError(answer.error) : answer.error)) entry.result = answer;
        site.update();
      };
      const stop = onAnswer(client, key, heard);
      // The parts of a response in parts, as they come (see `partCame`); one that came between
      // the render and now is rendered.
      const stopParts = parts ? hearParts(client, key, heard) : undefined;
      if (parts && !site.heard && awaited.get(client)?.get(key)?.result !== rendered) site.update();
      return () => {
        unmounted?.();
        stopParts?.();
        stop();
        const left = (byKey.get(key) ?? 1) - 1;
        if (left) byKey.set(key, left);
        else {
          byKey.delete(key);
          release(client, key);
        }
      };
    }, [site, client, key, held, parts]);
    const patched = optimism.patch(client, good.key, good.data, artifact.nullable);
    site.handed = patched;
    let staleSites = staleShown.get(client);
    if (stale) {
      if (!staleSites) staleShown.set(client, (staleSites = new Map()));
      staleSites.set(site, [good.data, patched]);
    } else staleSites?.delete(site);
    // Stale data was fetched with the earlier variables: the guard compares reads with those, and
    // does not check the arguments of reads made on it (they are the new ones).
    const value = handOut(patched, artifact, good.variables);
    markStale(value, stale);
    // Asked again for these arguments while they show: not for data of earlier ones (`isStale`'s), not
    // on the server, nor in the render that hydrates the server's HTML (it shows what the server did).
    const refreshing = !stale && !hydratingHTML && typeof document !== 'undefined' && refreshingKey(client, good.key);
    site.refreshing = refreshing;
    // The objects the parts arrive on, for `<Later>`: retrying asks the request again, as `refetch` does.
    // A `<Later>` that retries asks the request again, as `refetch` does (`refetch: retry`).
    if (partsOwnErrors && request) {
      // Sent at once: the part's response ended, and an ask still on its way for the key is no answer
      // to wait for (Graphcache asks again by itself while its cache lacks a deferred field, and its
      // loop guard can drop that ask).
      const retry = () => void because({ reason: 'refetch', cause: { name: 'retry' } }, () => execute(request, 'network-only', true)).catch(() => {});
      place(client, key, artifact, patched, retry, partial, result.operation?.key === key ? (result as OperationResult) : undefined, good);
    }
    const state = stale || refreshing || good.errors.length ? { errors: good.errors, stale, refreshing } : NOT_STALE;
    handed.set(value as object, state);
    remember(value, patched, site, request!);
    if (!read) return value;
    // A definition hands out what its callback reads; `refetch`, `errorsOf` and `isStale` take that too,
    // as of this render: the same object is stale while `keepPrevious` keeps it for new arguments.
    const returned = read(value);
    if (typeof returned === 'object' && returned !== null && returned !== value) handed.set(returned, state);
    remember(returned, patched, site, request!);
    // The handle compiled code declares with the result (see `startQuery`): what the helpers take
    // when the result is a string, a number or null, which have no identity of their own.
    if (handle) {
      handed.set(handle, state);
      remember(handle, patched, site, request!);
    }
    return returned;
  };

  return {
    startQuery(first?: OperationArtifact | CompiledDefinition, second?: unknown, third?: QueryOptions, handle?: object) {
      if (!first) notCompiled();
      if (!isDefinition(first)) return query(first, (second as Record<string, unknown> | undefined) ?? NO_VARIABLES, third);
      if (isFeedDefinition(first)) throw feedMisuse('startQuery');
      const [variables, param] = first.variables(first.arity ? second : undefined);
      // `handle`: compiled code passes one when `errorsOf`, `isStale` or `refetch` is called on
      // the result, a fresh object each render that the helpers are given in its place.
      const options = (first.arity ? third : second) as QueryOptions | undefined;
      return query(first.artifact, variables, options, (data) => first.read(data, param), typeof handle === 'object' && handle !== null ? handle : undefined);
    },

    errorsOf(target) {
      const live = targetOf(target);
      if (live) return live.errors();
      const feed = pages?.errorsOf(target);
      if (feed) return feed;
      return (typeof target === 'object' && target !== null && handed.get(target)?.errors) || NO_ERRORS;
    },

    isStale(target) {
      const live = targetOf(target);
      if (live) return live.stale();
      const feed = pages?.isStale(target);
      if (feed !== undefined) return feed;
      return (typeof target === 'object' && target !== null && handed.get(target)?.stale) || false;
    },

    isRefreshing(target) {
      const live = targetOf(target);
      if (live) return live.refreshing?.() ?? false;
      const feed = pages?.isRefreshing(target);
      if (feed !== undefined) return feed;
      return (typeof target === 'object' && target !== null && handed.get(target)?.refreshing) || false;
    },

    startPages(artifact, variables, ...rest) {
      // `startPages(definition, arg, options)`: the feed a definition of `definePages()` reads.
      if (isFeedDefinition(artifact)) {
        const definition = artifact;
        const [arg, options] = (definition.arity ? [variables, rest[0]] : [undefined, variables]) as [unknown, PagesOptions | undefined];
        return startedPages().startPages(
          definition.artifact,
          (param) => definition.variables(param, arg),
          (query, param) => definition.read(query, param, arg),
          definition.previous ? { previous: definition.previous } : definition.next!,
          options,
        );
      }
      // A feed whose first page comes with its parent takes the parent's data first.
      const nested = !!artifact?.feed;
      const [page, next, options] = (nested ? rest.slice(1) : rest) as [PageCallback?, PagesThen?, PagesOptions?];
      if (!artifact || !variables || !page || !next) notCompiled('startPages');
      return startedPages().startPages(artifact, variables as PageVariables, page, next, options, nested ? { value: rest[0] } : undefined);
    },

    refetch(target, options) {
      if (process.env.NODE_ENV !== 'production' && hooks.isRendering?.()) {
        throw new Error(
          'tactiql: refetch() was called while rendering. Call it from an event handler or an effect, ' +
            'e.g. <button onClick={() => refetch(query)}>; rendering again must not start a request.',
        );
      }
      const requestPolicy = options?.requestPolicy ?? 'network-only';
      // A live query (`api.live()`), or the data it shows.
      const outside = targetOf(target);
      if (outside) return because({ reason: 'refetch', cause: { name: 'refetch' } }, () => outside.refetch(requestPolicy));
      const feed = pages?.refetcher(target);
      if (feed) return because({ reason: 'refetch', cause: { name: 'refetch' } }, () => feed(requestPolicy));
      const root = typeof target === 'object' && target !== null ? roots.get(target) : undefined;
      if (!root) {
        throw new Error(
          'tactiql: refetch() takes what startQuery() or startPages() returned, and this is something else ' +
            '(a copy, part of the data, or data a component received). Pass the value startQuery() returned; ' +
            'a child component that needs to refresh its parent\'s query should take an onRefresh prop.',
        );
      }
      // What each call site showing this data asks for now: a handler from an earlier
      // render refreshes what is on screen, on the client it shows it with now (another one
      // after a `Provider` switch). Without one, the request that produced it.
      const requests = new Map<Client, Map<number, Fetch>>();
      const live = [...new Set([...root.sites].map((site) => site.owner.current ?? site))]
        .filter((site) => site.live && site.request)
        .map((site) => site.request!);
      // A skipped query sent nothing, and has nothing to refresh.
      for (const request of live.length ? live : root.request ? [root.request] : []) {
        let byKey = requests.get(request.client);
        if (!byKey) requests.set(request.client, (byKey = new Map()));
        byKey.set(request.key, request);
      }
      return Promise.all([...requests.values()].flatMap((byKey) => [...byKey.values()].map((request) => because({ reason: 'refetch', cause: { name: 'refetch' } }, () => execute(request, requestPolicy))))).then(
        () => undefined,
      );
    },

    startMutation() {
      return mutationExecutor(hooks.useClient('startMutation')) as MutationExecutor;
    },

    startSubscription() {
      return subscriptionExecutor;
    },

    useAction<A extends unknown[], R>(action: (...args: A) => Promise<R>) {
      const [site] = hooks.useState<ActionSite>(() => ({ action: action as never, running: 0, mounted: false, run: undefined }));
      const [state, setState] = hooks.useState<{ pending: boolean; error: Error | undefined }>(() => IDLE);
      // The function of the render committed last: its closure is what is on screen.
      useLayoutEffect(() => {
        site.action = action as never;
        return () => {};
      }, [site, action]);
      // Mounted as the render commits, so a handler called right after sees it.
      useLayoutEffect(() => {
        site.mounted = true;
        return () => void (site.mounted = false);
      }, [site]);
      site.run ??= (...args: never[]) => {
        site.running++;
        if (site.mounted) setState(() => ({ pending: true, error: undefined }));
        // The call is over before anything else happens: describing what it threw may throw too.
        const settle = (thrown?: { value: unknown }) => {
          site.running--;
          if (!site.mounted) return;
          const error = thrown && asError(thrown.value);
          setState((previous) => ({ pending: site.running > 0, error: error ?? previous.error }));
        };
        let promise: Promise<unknown>;
        try {
          promise = Promise.resolve(site.action(...args));
        } catch (thrown) {
          promise = Promise.reject(thrown);
        }
        return promise.then(
          (value) => {
            settle();
            return value;
          },
          (thrown: unknown) => {
            settle({ value: thrown });
            return undefined;
          },
        );
      };
      return [site.run as unknown as (...args: A) => Promise<R | undefined>, state.pending, state.error] as const;
    },
  };
}
