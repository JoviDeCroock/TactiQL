import {
  createRequest,
  type AnyVariables,
  type Client,
  type CombinedError,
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
  completes,
  consumePreload,
  guardUncompiled,
  isDefinition,
  mutationExecutor,
  preloaded,
  requestPolicyOf,
  skippedBy,
  type CompiledDefinition,
} from './client.ts';
import { errorEntries, NO_ERRORS, queryError } from './errors.ts';
import { guardData, markStale } from './guard.ts';
import * as optimism from './optimistic.ts';
import { createPages, type NextCallback, type PageCallback, type PageVariables } from './pages.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * The hooks a view library and its urql binding provide. React with `urql` and Preact
 * with `@urql/preact` share this shape, so one implementation serves both.
 */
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
    },
    ...unknown[],
  ];
  useClient(): Client;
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
  /**
   * Whether `useQuery` runs in urql's Suspense mode and suspends until its result is
   * there (the default). When false it does not suspend, and `startQuery` suspends
   * itself until the result of the request is in (`awaitResult`).
   */
  suspense?: boolean;
}

/**
 * What compiled code calls in place of `mutation.field(args, options)`:
 * `mutation(artifact, "field", variables, options)`.
 */
export type MutationExecutor = (
  artifact?: OperationArtifact,
  field?: string,
  variables?: Record<string, unknown>,
  options?: MutationOptions<unknown>,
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
  /**
   * `startQuery(definition, arg?, options?)`: runs a definition (see `defineQuery`) and
   * returns what its callback reads from the data. Source code calls it this way; it is
   * not compiled, the definition carries its operation.
   */
  startQuery(definition: CompiledDefinition, argOrOptions?: unknown, options?: QueryOptions): unknown;
  /**
   * The runtime behind the generated `startPages`. Source code passes the two
   * callbacks (after the source, for a feed whose first page comes with its parent);
   * the compiler puts the operation and a function computing each page's variables in
   * front of them.
   */
  startPages(artifact?: OperationArtifact, variables?: PageVariables, ...rest: unknown[]): Pages<unknown>;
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
  /** When its failure was first handed out here, if it failed: it is held from then (see `moment`). */
  failed?: Moment;
}

/** When a failure was first handed out: the moment (see `moment`) and the time. */
interface Moment {
  moment: number;
  at: number;
}

/**
 * Whether a result answers a request sent to the network, rather than being read from a
 * cache: urql's document cache and Graphcache mark what they hand out of the cache.
 */
const fromNetwork = (result: OperationResult): boolean => {
  const outcome = result.operation.context.meta?.cacheOutcome;
  return outcome !== 'hit' && outcome !== 'partial';
};

/**
 * One context per artifact, request policy and Suspense mode: urql restarts a query
 * whose context object changes.
 */
/**
 * Clients on which a query committed. Before that, urql's cache holds only what server
 * rendering put there (urql's `ssrExchange` restores it), so a first render that finds data
 * in it is hydrating what the server rendered.
 */
const committed = new WeakSet<Client>();

const queryContexts = new WeakMap<OperationArtifact, Map<string, Partial<OperationContext>>>();

function queryContext(artifact: OperationArtifact, requestPolicy?: QueryOptions['requestPolicy'], suspense = true): Partial<OperationContext> {
  let byPolicy = queryContexts.get(artifact);
  if (!byPolicy) queryContexts.set(artifact, (byPolicy = new Map()));
  const id = `${suspense} ${requestPolicy ?? ''}`;
  let context = byPolicy.get(id);
  if (!context) {
    context = withTypenames(artifact, requestPolicy ? { suspense, requestPolicy } : { suspense })!;
    byPolicy.set(id, context);
  }
  return context;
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

/** A `startQuery()` call site: what it asks for now, and the last data it showed. */
interface QuerySite {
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
  /**
   * The request the call site mounted with while its client was hydrating (no query on it
   * had committed yet): `cache-and-network` reads it as `cache-first`. Cleared when the
   * variables change.
   */
  hydrating: number | undefined;
  /** What was handed out of `good`: the data with any optimistic overlays applied. */
  handed: unknown;
  /** Renders the call site again, when overlays change what it shows. */
  update(): void;
}

/** Data a call site received: the request it belongs to, and the errors of the result it came with. */
interface Snapshot {
  key: number;
  data: unknown;
  /** The variables it was fetched with, which the development guard compares reads with. */
  variables: Record<string, unknown>;
  errors: readonly QueryErrorEntry[];
}

/** Data `startQuery()` handed out: the call sites that showed it, and the request it came from (none when it was skipped). */
interface Root {
  sites: Set<QuerySite>;
  request: Fetch | undefined;
}

/** What `errorsOf` and `isStale` say about data `startQuery()` handed out. */
interface Handed {
  errors: readonly QueryErrorEntry[];
  stale: boolean;
}

export { skippedBy };

/**
 * Whether data fetched with `before` has the shape a request with `after` gets: no
 * variable of an `@include` condition differs.
 */
export function sameShape(artifact: OperationArtifact, before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>): boolean {
  return (artifact.guards ?? []).every((name) => !!before[name] === !!after[name]);
}
const NO_VARIABLES: Record<string, unknown> = Object.freeze({}) as Record<string, unknown>;
const IDLE = Object.freeze({ pending: false, error: undefined });
const NOT_STALE: Handed = Object.freeze({ errors: NO_ERRORS, stale: false });

/**
 * One subscription stream, from when it is opened until it is closed. Events and a
 * reducer's state belong to the stream, not to its variables: going back to
 * variables used before opens a new stream that starts from nothing.
 */
interface Stream {
  client: Client;
  key: number;
  context: Partial<OperationContext> | undefined;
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
  /** The object types whose queries refetch on each event (the latest render's option). */
  refetch?: readonly string[] | undefined;
}

const NOTHING_RECEIVED: Received = Object.freeze({ stream: undefined, received: false });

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
 *   hand-written error boundary or mounts the component again); with Preact, by the
 *   commit that follows the render that threw (Preact renders without yielding, so the
 *   next render is a new one); and otherwise a second after it was first handed out (a
 *   reset or a remount done by code alone, in React, which tells a library nothing when it
 *   commits).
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

/** Whether a failure first handed out then is let go now (see `moment`). */
function released(failed: Moment): boolean {
  return failed.moment < moment || Date.now() - failed.at > failureHeld;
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

/** Called by a view library that renders without yielding when it commits: the renders after it are new ones. */
export function renderCommitted(): void {
  nextMoment();
}

export function createBindings(hooks: UrqlHooks): Bindings {
  if (hooks.isRendering) addRenderCheck(hooks.isRendering);
  const awaited = new WeakMap<Client, Map<number, Awaited>>();

  const roots = new WeakMap<object, Root>();
  const handed = new WeakMap<object, Handed>();

  /** A result for exactly this request in urql's cache, read without sending anything. */
  const readCached = (client: Client, query: DocumentInput, variables: Record<string, unknown>, context: Partial<OperationContext>) => {
    const cached = client.readQuery(query, variables, { ...context, requestPolicy: 'cache-only' });
    return cached && cached.data != null && !cached.error ? cached : undefined;
  };

  /**
   * The first loads that went to an error boundary, by client and request, and when (see
   * `moment`). urql's hook hands the failure back to the renders after it (marked stale or
   * not) until a request replaces it: the renders of its moment throw it again, a render
   * after it asks for the request anew.
   */
  const thrownFor = new WeakMap<Client, Map<number, Moment>>();
  const thrown = (client: Client, key: number) => {
    listenForInput();
    let byKey = thrownFor.get(client);
    if (!byKey) thrownFor.set(client, (byKey = new Map()));
    if (!byKey.has(key)) byKey.set(key, { moment, at: Date.now() });
  };

  /**
   * The result for exactly this request, when the binding's own hook is still holding
   * on to the result of earlier variables, has none yet (outside Suspense mode), or
   * there is no hook. Suspends (throws a promise) until it is there; every call site
   * waiting for one request shares it.
   */
  const awaitResult = (
    client: Client,
    query: DocumentInput,
    variables: Record<string, unknown>,
    key: number,
    context: Partial<OperationContext>,
    again = false,
  ): OperationResult => {
    // After the first fetch the cache usually has it; reading it does not hit the network.
    const cached = readCached(client, query, variables, context);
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
      started.promise = client
        .query(query, variables, context)
        .toPromise()
        .then((result: OperationResult | undefined) => {
          // Ended without a result: another reader of the request (urql's hook, unmounting or
          // suspending) tore it down, which ends every source of it. The next render asks again.
          if (result) started.result = result;
          else if (requests!.get(key) === started) requests!.delete(key);
        });
      requests.set(key, (entry = started));
    }
    if (!entry.result) throw entry.promise;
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
      entry.failed = { moment, at: Date.now() };
    }
    return entry.result;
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
    if (requests?.get(key)?.result) requests.delete(key);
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

  const pages = createPages({
    useClient: hooks.useClient,
    useState: hooks.useState,
    useEffect: hooks.useEffect,
    useLayoutEffect,
    awaitResult,
    release,
    handOut,
    queryContext: (artifact) => queryContext(artifact),
    toDocument: (artifact) => toDocument(artifact),
    skipped: skippedBy,
    sameShape,
  });

  /** Refetches running, by client and request key. */
  const running = new WeakMap<Client, Map<number, Promise<void>>>();

  /**
   * Runs a request again; resolves once the fresh (not stale) result from the network is
   * in. A refetch of a request that is being refetched already shares that one. urql
   * drops a request whose key is in flight otherwise, and this one then gets that result.
   * urql hands every result for the key to everyone waiting for it, so a cache read that
   * another render starts meanwhile reaches this one too: it is not the answer.
   */
  const execute = (request: Fetch, requestPolicy: NonNullable<RefetchOptions['requestPolicy']>): Promise<void> => {
    let byKey = running.get(request.client);
    if (!byKey) running.set(request.client, (byKey = new Map()));
    const known = byKey.get(request.key);
    if (known) return known;
    const promise = new Promise<OperationResult>((resolve) => {
      let done = false;
      const subscription = request.client
        .query(request.query, request.variables, { ...request.context, requestPolicy })
        .subscribe((result) => {
          if (done || result.stale || result.hasNext || !fromNetwork(result)) return;
          done = true;
          resolve(result);
          // Subscribing can deliver a result synchronously, before `subscription` is set.
          queueMicrotask(() => subscription.unsubscribe());
        });
    })
      .then((result) => {
        // The hook that shows it may not be subscribed yet; the overlays learn it was answered.
        optimism.answered(request.client, request.key, result);
        if (result.error) throw queryError(request.artifact, request.query, result.error);
      })
      .finally(() => byKey.delete(request.key));
    byKey.set(request.key, promise);
    return promise;
  };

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
      let last = Date.now();
      const schedule = (delay: number) => {
        if (stopped || busy || timer !== undefined) return;
        timer = setTimeout(tick, Math.max(0, delay));
      };
      const tick = () => {
        timer = undefined;
        // A hidden page waits; becoming visible resumes it.
        if (stopped || !visible()) return;
        const request = site.request;
        if (!request) return schedule(interval);
        busy = true;
        last = Date.now();
        execute(request, 'network-only')
          .catch(() => {})
          .finally(() => {
            busy = false;
            schedule(interval - (Date.now() - last));
          });
      };
      const onVisibility = () => {
        if (!visible() || busy) return;
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        schedule(interval - (Date.now() - last));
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
    if (!reducer) options = reducerOrOptions as SubscriptionOptions | undefined;
    const client = hooks.useClient();
    const request = createRequest(toDocument(artifact), variables);
    const pause = !!options?.pause;
    const context = options?.context;

    const [site] = hooks.useState<CallSite>(() => ({ open: undefined, field, reducer }));
    site.field = field;
    site.reducer = reducer;
    site.refetch = options?.refetch;
    const [state, setState] = hooks.useState<Received>(() => NOTHING_RECEIVED);

    hooks.useEffect(() => {
      if (pause) return () => {};
      const stream: Stream = { client, key: request.key, context };
      site.open = stream;
      let previous: OperationResult | undefined;
      const subscription = client.executeSubscription(request, context).subscribe((result) => {
        // A stream that was closed can still deliver what was already on its way.
        if (site.open !== stream) return;
        // The stream ended: urql hands out the last event again, which the reducer must not fold twice.
        if (completes(result, previous)) return;
        previous = result;
        // Its objects patch what is on screen, as a mutation's result does.
        if (!result.error && result.data != null) optimism.event(client, artifact, result.data, site.refetch);
        setState((current) => {
          if (site.open !== stream) return current;
          const base = current.stream === stream ? current : { stream, received: false };
          if (result.error) return { ...base, error: result.error };
          if (result.data == null) return base;
          const event = guardData(result.data as Record<string, unknown>, artifact, variables)[site.field];
          const value = site.reducer ? site.reducer(base.received ? base.value : undefined, event) : event;
          return { stream, received: true, value };
        });
      });
      return () => {
        if (site.open === stream) site.open = undefined;
        subscription.unsubscribe();
      };
    }, [client, request.key, pause, context]);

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
  const query = (artifact: OperationArtifact, variables: Record<string, unknown>, options: QueryOptions | undefined, read?: (data: unknown) => unknown): unknown => {
    const client = hooks.useClient();
    const query = toDocument(artifact);
    const partial = !!options?.partial;
    const keep = !!options?.keepPrevious;
    const skipped = skippedBy(artifact, variables);
    const requested = createRequest(query, variables);
    const { key } = requested;
    const [, setVersion] = hooks.useState(() => 0);
    const [site] = hooks.useState<QuerySite>(() => ({
      live: false,
      request: undefined,
      good: undefined,
      shown: undefined,
      empty: undefined,
      last: undefined,
      loading: false,
      hydrating: committed.has(client) ? undefined : key,
      handed: undefined,
      update: () => setVersion((version) => version + 1),
    }));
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
    if (!override && !skipped) {
      preload = preloaded(client, key);
      if (preload === 'failed') override = 'network-only';
      else if (preload === 'ready') {
        const policy = requestPolicyOf(client, requested, options?.requestPolicy);
        if (policy === 'network-only' || policy === 'cache-and-network') override = 'cache-first';
      }
    }
    // Hydrating, the data the server rendered with is not fetched again: `cache-and-network`
    // reads the cache first. Without server rendering the cache is empty at that point, so
    // the query is sent either way.
    let policy = override ?? options?.requestPolicy;
    if (policy === 'cache-and-network' && site.hydrating !== undefined) policy = 'cache-first';
    // With `keepPrevious` urql's hook must not suspend for new variables: the call site
    // decides, and suspends itself (`awaitResult`) only when the previous data cannot stay.
    const context = queryContext(artifact, policy, keep ? false : (hooks.suspense ?? true));
    useLayoutEffect(() => {
      if (preload) consumePreload(client, key);
      shot.client = override ? client : undefined;
      shot.key = override ? key : undefined;
      shot.policy = override;
      return () => {};
    }, [client, key, override, preload]);
    // A skipped query keeps its hook, paused: hooks are called in the same order every render.
    const [result] = hooks.useQuery({ query, variables, context, pause: skipped });
    const request: Fetch | undefined = skipped ? undefined : { artifact, client, query, variables, key, context };
    // `refetch` acts on what is on screen: the request is registered when the render commits.
    useLayoutEffect(() => {
      committed.add(client);
      site.live = true;
      site.request = request;
      return () => void (site.live = false);
    }, [site, client, query, key, context, skipped]);
    // Mounted call sites register for optimistic updates as they commit.
    useLayoutEffect(
      () =>
        optimism.watch(client, {
          typenames: artifact.typenames,
          shown: () => (site.shown ? [[site.shown.key, site.shown.data] as const] : []),
          // A refetch of ours is on its way even when the binding did not render its stale result.
          loading: (key) => site.loading || !!running.get(client)?.has(key),
          changed: () => {
            const shown = site.shown;
            if (shown && optimism.patch(client, shown.key, shown.data, artifact.nullable) !== site.handed) site.update();
          },
          reexecute: () => {
            const request = site.request;
            if (!request) return false;
            void request.client
              .query(request.query, request.variables, { ...request.context, requestPolicy: 'network-only' })
              .toPromise()
              .then((result) => optimism.answered(request.client, request.key, result));
            return true;
          },
        }),
      [site, client],
    );
    useLayoutEffect(() => {
      if (result.operation?.key === key && !result.stale && !result.fetching) release(client, key);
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
      useLayoutEffect(() => {
        site.shown = undefined;
        return () => {};
      }, [site, empty]);
      const value = handOut(empty, artifact, variables);
      handed.set(value as object, NOT_STALE);
      rememberSkipped(value);
      if (!read) return value;
      // A definition reads the empty root: its reads are under the conditions that excluded them.
      const returned = read(value);
      rememberSkipped(returned);
      return returned;
    }

    // What this call site received for these variables: the last render's, or what is on
    // screen when a render for other variables (a pending transition) came in between.
    const had = site.good?.key === key ? site.good : site.shown?.key === key ? site.shown : undefined;
    // A first load that fails throws to the error boundary; with `partial`, one with data shows it.
    const fails = (failed: { error?: CombinedError | undefined; data?: unknown }) => !!failed.error && (failed.data == null || !partial);
    let good: Snapshot;
    let stale = false;
    const snapshot = (from: { error?: CombinedError | undefined; data?: unknown }): Snapshot => ({
      key,
      data: from.data,
      variables,
      errors: partial ? errorEntries(query, from.error) : NO_ERRORS,
    });
    const failing = !had && result.operation?.key === key && fails(result);
    const last = failing ? thrownFor.get(client)?.get(key) : undefined;
    // Thrown in this moment: thrown again. In an earlier one: asked anew (see `moment`).
    const again = last !== undefined && released(last);
    if (again) thrownFor.get(client)!.delete(key);
    if (result.operation?.key !== key && had) {
      // Rendered again before the hook caught up (it does once the render commits): the
      // result this call site already received. `awaitResult` hands a result over once,
      // and another call site waiting for the same request may have taken it since; asking
      // again would start the request over, and then that call site the same.
      good = had;
    } else if (result.operation?.key !== key || (failing && (again || (last === undefined && result.stale)))) {
      // A failure handed back after a retry: urql replays it to every new reader while its
      // hook holds it, so the request is asked for on the network.
      const previous = site.good ?? site.shown;
      const cached = keep && previous && sameShape(artifact, previous.variables, variables) ? readCached(client, query, variables, context) : undefined;
      if (keep && previous && !cached && sameShape(artifact, previous.variables, variables)) {
        // `keepPrevious`: the data of the previous variables stays while urql's hook loads
        // these. It has the same shape (no condition differs), so the reads find their fields.
        good = previous;
        stale = true;
      } else {
        // A binding can hand back the previous result while new variables load. Its shape
        // belongs to those earlier variables (an @include may have been off), so the reads
        // this render makes could be missing from it: wait for the right result instead.
        // Outside Suspense mode the hook has no result at all until the request is in.
        // A failure handed out again, marked stale, is the failure of an earlier mount (the
        // error boundary was reset): urql's hook ends the request it stands for, so wait for one.
        const awaitedResult = cached ?? awaitResult(client, query, variables, key, again ? { ...context, requestPolicy: 'network-only' } : context, again);
        if (fails(awaitedResult)) {
          thrown(client, key);
          throw queryError(artifact, query, awaitedResult.error!);
        }
        good = snapshot(awaitedResult);
      }
    } else if (result.error && had && (result.data == null || !partial || result.data === had.data)) {
      // A refresh that failed, wholly or in part (a field's resolver threw), keeps what is
      // on screen; with `partial`, only one without data does.
      good = had;
    } else if (fails(result)) {
      // A first load that failed goes to the error boundary, also with partial data.
      thrown(client, key);
      throw queryError(artifact, query, result.error!);
    } else {
      good = had && had.data === result.data ? had : snapshot(result);
      thrownFor.get(client)?.delete(key);
    }
    site.good = good;
    useLayoutEffect(() => {
      site.shown = good;
      return () => {};
    }, [site, good]);
    const patched = optimism.patch(client, good.key, good.data, artifact.nullable);
    site.handed = patched;
    // Stale data was fetched with the earlier variables: the guard compares reads with those, and
    // does not check the arguments of reads made on it (they are the new ones).
    const value = handOut(patched, artifact, good.variables);
    markStale(value, stale);
    const state = stale || good.errors.length ? { errors: good.errors, stale } : NOT_STALE;
    handed.set(value as object, state);
    remember(value, patched, site, request!);
    if (!read) return value;
    // A definition hands out what its callback reads; `refetch`, `errorsOf` and `isStale` take that too.
    const returned = read(value);
    if (typeof returned === 'object' && returned !== null && returned !== value && !handed.has(returned)) handed.set(returned, state);
    remember(returned, patched, site, request!);
    return returned;
  };

  return {
    startQuery(first?: OperationArtifact | CompiledDefinition, second?: unknown, third?: QueryOptions) {
      if (!first) notCompiled();
      if (!isDefinition(first)) return query(first, (second as Record<string, unknown> | undefined) ?? NO_VARIABLES, third);
      const [variables, param] = first.variables(first.arity ? second : undefined);
      return query(first.artifact, variables, (first.arity ? third : second) as QueryOptions | undefined, (data) => first.read(data, param));
    },

    errorsOf(target) {
      const feed = pages.errorsOf(target);
      if (feed) return feed;
      return (typeof target === 'object' && target !== null && handed.get(target)?.errors) || NO_ERRORS;
    },

    isStale(target) {
      const feed = pages.isStale(target);
      if (feed !== undefined) return feed;
      return (typeof target === 'object' && target !== null && handed.get(target)?.stale) || false;
    },

    startPages(artifact, variables, ...rest) {
      // A feed whose first page comes with its parent takes the parent's data first.
      const nested = !!artifact?.feed;
      const [page, next, options] = (nested ? rest.slice(1) : rest) as [PageCallback?, NextCallback?, PagesOptions?];
      if (!artifact || !variables || !page || !next) notCompiled('startPages');
      return pages.startPages(artifact, variables, page, next, options, nested ? { value: rest[0] } : undefined);
    },

    refetch(target, options) {
      if (process.env.NODE_ENV !== 'production' && hooks.isRendering?.()) {
        throw new Error(
          'nogql: refetch() was called while rendering. Call it from an event handler or an effect, ' +
            'e.g. <button onClick={() => refetch(query)}>; rendering again must not start a request.',
        );
      }
      const requestPolicy = options?.requestPolicy ?? 'network-only';
      const feed = pages.refetcher(target);
      if (feed) return feed(requestPolicy);
      const root = typeof target === 'object' && target !== null ? roots.get(target) : undefined;
      if (!root) {
        throw new Error(
          'nogql: refetch() takes what startQuery() or startPages() returned, and this is something else ' +
            '(a copy, part of the data, or data a component received). Pass the value startQuery() returned; ' +
            'a child component that needs to refresh its parent\'s query should take an onRefresh prop.',
        );
      }
      // What each call site showing this data asks for now: a handler from an earlier
      // render refreshes what is on screen. Without one, the request that produced it.
      const requests = new Map<Client, Map<number, Fetch>>();
      const live = [...root.sites].filter((site) => site.live && site.request).map((site) => site.request!);
      // A skipped query sent nothing, and has nothing to refresh.
      for (const request of live.length ? live : root.request ? [root.request] : []) {
        let byKey = requests.get(request.client);
        if (!byKey) requests.set(request.client, (byKey = new Map()));
        byKey.set(request.key, request);
      }
      return Promise.all([...requests.values()].flatMap((byKey) => [...byKey.values()].map((request) => execute(request, requestPolicy)))).then(
        () => undefined,
      );
    },

    startMutation() {
      return mutationExecutor(hooks.useClient()) as MutationExecutor;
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
        const settle = (error: Error | undefined) => {
          site.running--;
          if (!site.mounted) return;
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
            settle(undefined);
            return value;
          },
          (thrown: unknown) => {
            settle(thrown instanceof Error ? thrown : new Error(String(thrown)));
            return undefined;
          },
        );
      };
      return [site.run as unknown as (...args: A) => Promise<R | undefined>, state.pending, state.error] as const;
    },
  };
}
