/**
 * Queries as signals: `api.live(definition, arg)` keeps a definition's result in three
 * read-only signals of `@preact/signals-core`, `{ data, loading, error }`, with no
 * component owning it. `@preact/signals` and `@preact/signals-react` re-export the same
 * core, so one adapter serves Preact, React and code without a view library.
 *
 * The generated module takes `connect` from here when the config has `signals: true`;
 * nothing else in the runtime imports this entry, so a project without signals never
 * loads `@preact/signals-core`.
 *
 * Policy is the library's: the same document, variables and cache key as every other way
 * of running the definition; a first load with an error shows no data (unless `partial`);
 * a refresh that fails keeps the data; a new argument clears the data (unless
 * `keepPrevious`, which marks it stale); results of an earlier argument are dropped.
 *
 * A live query has no render to compute its variables in: they are computed in a tracked
 * scope (`follow`), so every signal the compiled `variables()` reads (the argument, a
 * signal a reader's field argument or condition reads) runs the definition again when it
 * changes, once per batch. A change of such a signal alone keeps the argument's data on
 * screen, marked stale, until the answer for the new variables is in.
 */
import { batch, computed, effect, Signal, untracked, type ReadonlySignal } from '@preact/signals-core';
import { CombinedError, createRequest, type Client, type OperationContext, type OperationResult } from '@urql/core';
import {
  carried,
  connect as connectCore,
  answerOf,
  cachePartial,
  abortableResult,
  consumePreload,
  emptyRoot,
  isDefinition,
  chainOfDefinition,
  isFeedDefinition,
  onAnswer,
  onNetworkAnswer,
  onPreload,
  preloaded,
  failedWith,
  readCache,
  registerSession,
  registerTarget,
  requestPolicyOf,
  sameShape,
  skippedBy,
  targetOf,
  type Api,
  type CompiledDefinition,
  type CompiledFeedDefinition,
  type FetchOptions,
  type WatchState,
  type Watching,
  type Target,
  networkAnswer,
  untilAborted,
  definitionVariables,
  pageVariables,
} from './client.ts';
import type { ConnectOptions } from './hydration.ts';
import { errorEntries, feedError, NO_ERRORS, queryError, type FeedError } from './errors.ts';
import { guardData, liveMocks, markStale, sentVariables, type MockedState } from './guard.ts';
import { toDocument, withTypenames, type OperationArtifact, type QueryErrorEntry, type RefetchOptions } from './index.ts';
import * as optimism from './views.ts';
import { sameParam, type createPages, type PagesRun, type PagesView } from './pages.ts';
import { features, notInstalled } from './features.ts';
import { answeredSince, holdOnScreen, lastWrite } from './ledger.ts';
import { callDirectives, changedBy, onDirectivesChange, type DirectiveValues } from './directives.ts';
import { answerOnItsWay, answerOrAsk, because, becauseUnless, currentReason, readingNow, refreshing as refreshingKey } from './reasons.ts';
import { pageError } from './parts.ts';
import { followParts, partsMissing, place } from './parts-slot.ts';

export { defineQuery, definePages, isDefinition, isFeedDefinition } from './client.ts';

/** By client, a signal `api.setDirectives()` changes: a live query reads it with its variables, so it asks again with the new values. */
const directivesSeen = new WeakMap<Client, Signal<number>>();
function directivesOf(client: Client): number {
  let seen = directivesSeen.get(client);
  if (!seen) {
    const created = (seen = new Signal(0));
    directivesSeen.set(client, created);
    onDirectivesChange(client, () => void (created.value += 1));
  }
  return seen.value;
}
export type { ReadonlySignal } from '@preact/signals-core';
export type { CompiledDefinition, FetchOptions, PreloadOptions, StreamOptions, WatchState, Watching } from './client.ts';

/** The options of `api.live()`. */
export interface LiveOptions {
  /** `cache-first` (the default), `cache-and-network` or `network-only`, when a subscriber starts it. */
  requestPolicy?: 'cache-first' | 'cache-and-network' | 'network-only';
  /** Show data that came with errors instead of none; `errorsOf(data)` lists them. */
  partial?: boolean;
  /** Keep the previous argument's data while the new one loads; `isStale(data)` is true meanwhile. */
  keepPrevious?: boolean;
  context?: Partial<OperationContext>;
}

/** What `api.live()` returns: the definition's result as signals. */
export interface Live<T> {
  /** What the definition's callback returns; `undefined` until the first result is in. */
  readonly data: ReadonlySignal<T | undefined>;
  /** Whether a request for the current argument is on its way. */
  readonly loading: ReadonlySignal<boolean>;
  /** Why the latest request failed, if it did. */
  readonly error: ReadonlySignal<Error | undefined>;
  /** Stops it for good (hot reload, tests): nothing is requested after this. */
  dispose(): void;
}

/** What `connect(client)` returns with signals: the core api, and `live`. */
export interface SignalsApi extends Api {
  /** A feed definition's pages as signals (see `LiveFeed`). */
  live(definition: CompiledFeedDefinition, ...rest: unknown[]): LiveFeed<unknown>;
  live(definition: unknown, ...rest: unknown[]): Live<unknown>;
}

/** What the three signals show, written together. */
interface State {
  readonly data: unknown;
  readonly loading: boolean;
  readonly error: Error | undefined;
  /** The client its data came from (`null`: there is none, signed out); undefined before the first read. */
  readonly client?: Client | null | undefined;
  /** The request it belongs to; undefined before the first argument is known. */
  readonly key: number | undefined;
  /** The variables the data was fetched with (the guard compares reads with them). */
  readonly variables: Record<string, unknown> | undefined;
  /** The data belongs to an earlier argument (`keepPrevious`). */
  readonly stale: boolean;
  /** The errors of the result the data came from (`partial` only). */
  readonly errors: readonly QueryErrorEntry[];
  /** What the definition's callback read the data with (the argument, as it reads it). */
  readonly param?: unknown;
}

const valueOf = Object.getOwnPropertyDescriptor(Signal.prototype, 'value')!;
const BRAND = Symbol.for('preact-signals');

/** Whether a value is a signal of `@preact/signals` (any copy of the core). */
function isSignal(value: unknown): value is ReadonlySignal<unknown> {
  return typeof value === 'object' && value !== null && (value as { brand?: unknown }).brand === BRAND && typeof (value as ReadonlySignal).peek === 'function';
}

/**
 * A read-only signal whose value, while nothing observes the live query, is what the
 * client's cache has for the current argument: `.peek()`, a read outside any effect and the
 * first read of a new subscriber see the cached data at once, and start nothing.
 */
class Reading<T> extends Signal<T> {
  private readonly sync: () => void;
  private readonly follow: () => void;

  constructor(initial: T, sync: () => void, follow: () => void, watched: () => void, unwatched: () => void) {
    super(initial, { watched, unwatched });
    this.sync = sync;
    this.follow = follow;
  }

  override get value(): T {
    this.sync();
    // A subscriber (an effect, a watched computed) starts the live query here.
    const value = valueOf.get!.call(this) as T;
    // A computed nobody watches depends on what the value is read from (see `follow` in `live`).
    this.follow();
    return value;
  }

  /** Written by the live query only. */
  write(value: T): void {
    valueOf.set!.call(this, value);
  }
}

/** What a subscriber started: the argument it follows and the request of the current one. */
interface Active {
  /** Stops following the argument and the signals the variables read. */
  unfollow: (() => void) | undefined;
  /** The client and variables now: computed again when the client, the argument or a signal they read changes. */
  request: ReadonlySignal<Asked>;
  /** The value of `request` last switched to. */
  seen: Asked | undefined;
  current: Watched | undefined;
}

/** The client, the variables of an argument, what the definition's callback reads with, and the request's key. */
interface Request {
  client: Client;
  variables: Record<string, unknown>;
  param: unknown;
  key: number;
}

/** What a live query asks for now: a request, the error computing its variables threw, or nothing (no client: signed out). */
type Asked = Request | { thrown: Error } | { signedOut: true };

/** A `refetch()` on its way: what lets go of it, the client it asked, and the subscriber's run it was made in. */
interface Refetching {
  controller: AbortController;
  client: Client;
  run: Active | undefined;
}

/** The request of one argument, while observed. */
interface Watched {
  client: Client;
  key: number;
  variables: Record<string, unknown>;
  param: unknown;
  /** The latest response data for it, before optimistic values. */
  raw: unknown;
  /** Whether `raw` came with errors (`partial`). */
  errors: readonly QueryErrorEntry[];
  loading: boolean;
  /** The data kept on screen, stale, until `raw` is in (`keepPrevious`, or variables changed with the argument). */
  kept: Shown | undefined;
  /** `raw` is a response in parts still arriving (`hasNext`, see parts.ts): its next payloads show as they come. */
  open: boolean;
  stop(): void;
}

/** A shown value, kept so the same data is the same object (signals compare with `===`). */
interface Shown {
  client: Client;
  key: number;
  raw: unknown;
  patched: unknown;
  param: unknown;
  variables: Record<string, unknown>;
  value: unknown;
}

/**
 * The error of variables that read the live query computing them: a query cannot depend on
 * its own result (the compiler rejects it, TACTIQL1149; this stops what it could not see).
 */
function ownRead(name: string): Error {
  return new Error(
    `tactiql: the variables of ${name} read the live query that runs it (its data, loading or error), and a query cannot depend on its ` +
      'own result. Make a second definition that takes the value as its argument and run it on the first one\'s data: ' +
      'api.live(second, computed(() => current.data.value?.count)).',
  );
}

/** Where a live query gets its client: one for good (`connect(client)`), or a signal of the current one (`connect(signal)`). */
type Clients = Client | ReadonlySignal<Client | null>;

const SIGNED_OUT: Asked = Object.freeze({ signedOut: true as const });

function live(clients: Clients, compiled: CompiledDefinition, argument: unknown, options: LiveOptions | undefined): Live<unknown> {
  const { artifact } = compiled;
  const query = toDocument(artifact);
  const partial = !!options?.partial;
  const keep = !!options?.keepPrevious;
  const base = withTypenames(artifact, options?.context);
  // Its response arrives in parts (`@defer`, see parts.ts): in the browser, a first load shows
  // them as they come; a server's read waits for the complete result, as a component's does.
  const parts = !!artifact.parts?.length && typeof window !== 'undefined';
  /** The error of a result that is the live query's: with parts, not the errors its parts brought (their `<Later>` shows those). */
  const own = (failed: CombinedError | undefined) => (parts ? pageError(failed) : failed);
  /**
   * A `<Later>`'s retry: asks the argument again, as `refetch` does (`refetch: retry`), sent at
   * once: the part's response ended, and an ask of the key still on its way is no answer to
   * wait for (Graphcache asks again by itself while its cache lacks a deferred field, and urql
   * drops that ask, see `letGo` in ledger.ts).
   */
  const retry = () => void because({ reason: 'refetch', cause: { name: 'retry' } }, () => refetch('network-only', true)).catch(() => {});
  let active: Active | undefined;
  let observers = 0;
  let disposed = false;
  let state: State = { data: undefined, loading: true, error: undefined, key: undefined, variables: undefined, stale: false, errors: NO_ERRORS };
  let shown: Shown | undefined;
  /** Set while the variables are computed: a read of this live query's own signals then throws instead of looping. */
  let computing = false;
  /** What a test put in the signals (`mockLive()` of `@tactiql/runtime/testing`): nothing is requested meanwhile. */
  let mocked: MockedState | undefined;
  /**
   * Written when the cache may have changed while nothing observes the live query: every
   * read nobody observes depends on it, so a `computed` nobody watches reads the cache again.
   */
  const cache = new Signal(0);
  /**
   * What a subscriber asked last, to tell why the next request is sent (`arguments`,
   * `client`): `null` after a sign-out (the next request is for another client), and none
   * of the last client's own objects.
   */
  let lastAsked: { client: Client; variables: Record<string, unknown> } | null | undefined;

  /** The client now, without subscribing to it; `null` when there is none (signed out). */
  const clientNow = (): Client | null => (isSignal(clients) ? clients.peek() : clients);
  /** The argument now: a signal's value is read without subscribing to it. */
  const currentArg = () => (isSignal(argument) ? argument.peek() : argument);

  /** What the definition reads of a result, with optimistic values: the same object for the same data of the same client. */
  const show = (client: Client, key: number, raw: unknown, param: unknown, variables: Record<string, unknown>, result?: OperationResult) => {
    const same = shown?.client === client;
    // A cache that builds new objects for each read (Graphcache) gives equal data for the same request: shown as before.
    if (same && shown!.raw !== raw && shown!.variables === variables && sameParam(shown!.raw, raw)) raw = shown!.raw;
    const patched = optimism.patch(client, key, raw, artifact.nullable);
    if (same && shown!.raw === raw && shown!.patched === patched && shown!.variables === variables && sameParam(shown!.param, param)) return shown!.value;
    const value = compiled.read(guardData(patched, artifact, variables, true), param);
    // The objects the parts arrive on, for `<Later>` (see parts.ts).
    if (parts) place(client, key, artifact, patched, retry, partial, result?.operation?.key === key ? result : undefined);
    shown = { client, key, raw, patched, param, variables, value };
    return value;
  };

  /**
   * The data a state shows, with the overlays pending now: what is kept on screen while
   * something else loads (`keepPrevious`, the argument's data while new variables load, a
   * failed refresh) is the server's data with them, never with one that has let go since.
   */
  const reshown = (from: State): unknown =>
    shown && shown.value === from.data ? show(shown.client, shown.key, shown.raw, shown.param, shown.variables) : from.data;

  const target: Target = {
    refetch: (requestPolicy) => refetch(requestPolicy),
    errors: () => state.errors,
    stale: () => state.stale,
    // `loading` with the argument's data shown, but not for a poll (the request log's tag): read as a
    // signal, so what calls it (a component, an effect, a `computed`) follows it.
    refreshing: () => {
      if (!loading.value) return false;
      const { client, key, data, stale } = state;
      return data !== undefined && !stale && !!client && key !== undefined && refreshingKey(client, key);
    },
  };

  const publish = (next: State) => {
    state = next;
    markStale(next.data, next.stale);
    registerTarget(next.data, target);
    batch(() => {
      data.write(next.data);
      loading.write(next.loading);
      error.write(next.error);
    });
  };

  const sameState = (a: State, b: State) => a.data === b.data && a.loading === b.loading && a.error === b.error;

  /** Whether the state is the data of this request of this client. */
  const holding = (client: Client, key: number) => state.client === client && state.key === key;

  /** What a live query shows with no client (signed out): nothing, and nothing on its way. */
  const signedOut = (): State => ({ data: undefined, loading: false, error: undefined, client: null, key: undefined, variables: undefined, stale: false, errors: NO_ERRORS });

  /**
   * The request of an argument on a client, or the error computing its variables threw (a
   * default, or a read of this live query's own signals). Inside an effect, the signals they
   * read are followed.
   */
  const variablesOf = (client: Client | null, arg: unknown): Asked => {
    if (!client) return SIGNED_OUT;
    computing = true;
    try {
      directivesOf(client);
      const [variables, param] = definitionVariables(client, compiled, compiled.arity ? arg : undefined, callDirectives(options));
      return { client, variables, param, key: createRequest(query, variables).key };
    } catch (thrown) {
      return { thrown: thrown instanceof Error ? thrown : new Error(String(thrown)) };
    } finally {
      computing = false;
    }
  };

  /**
   * Whether the data on screen stays, marked stale, while the request of other variables
   * loads: it is this client's (never another client's, not with `keepPrevious`), and the
   * argument is the same (a signal only the variables read changed: the data is still that
   * argument's), or `keepPrevious` keeps it and the new variables select the same fields.
   */
  const holds = (previous: State, client: Client, param: unknown, variables: Record<string, unknown>) =>
    previous.client === client && previous.data !== undefined && previous.variables !== undefined && !previous.error &&
    (sameParam(previous.param, param) || (keep && sameShape(artifact, previous.variables, variables)));

  /** The error a failed answer shows as: the same object for the same answer (signals compare with `===`). */
  const failures = new WeakMap<object, Error>();
  const failureFrom = (failed: CombinedError): Error => {
    let failure = failures.get(failed);
    if (!failure) failures.set(failed, (failure = queryError(artifact, query, failed)));
    return failure;
  };

  /** What nobody observing it shows: what the client's cache has for the current argument, else what was last shown of it. */
  const snapshot = (): State => {
    const request = variablesOf(clientNow(), currentArg());
    if ('signedOut' in request) {
      // Nothing of the last client stays referenced (see `switchTo`).
      shown = undefined;
      return signedOut();
    }
    if ('thrown' in request) return { ...state, data: undefined, loading: false, error: request.thrown, key: undefined, stale: false, errors: NO_ERRORS };
    const { client, variables, param, key } = request;
    const sent = holding(client, key) && state.variables ? state.variables : sentVariables(variables);
    if (skippedBy(artifact, variables)) {
      // Nothing is sent for this argument: the definition reads the empty root with it.
      return { data: show(client, key, emptyRoot(artifact), param, sent), loading: false, error: undefined, client, key, variables: sent, stale: false, errors: NO_ERRORS, param };
    }
    // With the errors a cache kept the data of (see `carried`); nothing after a failure, which asks again.
    const cached = readCache(client, query, variables, base);
    // What a cache has of the query in part is not in the cache, unless it shows partial data (see `cachePartial`).
    // Nor are the first payloads of a response in parts it kept (a stream torn down midway), or a
    // read lacking a part no response of it brought (see `partsMissing`): a subscriber asks.
    if (
      cached && cached.data != null && (!own(cached.error) || partial) && (partial || !cachePartial(cached)) &&
      !cached.hasNext && !(parts && partsMissing(client, key, artifact, cached))
    ) {
      const errors = partial ? errorEntries(query, cached.error) : NO_ERRORS;
      return { data: show(client, key, cached.data, param, sent), loading: false, error: undefined, client, key, variables: sent, stale: false, errors, param };
    }
    // One key is one result: its latest answer failed (another live query's refetch, a component,
    // api.fetch), so this one shows that error too, as a subscriber of the request would, keeping
    // the data it shows of it (a refresh that failed), or none (a first load that failed).
    const failed = failedWith(client, key);
    if (failed) {
      const failure = failureFrom(failed);
      if (holding(client, key) && state.data !== undefined) return { ...state, data: reshown(state), loading: false, error: failure };
      return { data: undefined, loading: false, error: failure, client, key, variables: undefined, stale: false, errors: NO_ERRORS };
    }
    if (holding(client, key)) return { ...state, data: reshown(state) };
    if (holds(state, client, param, variables)) return { ...state, data: reshown(state), loading: true, stale: true };
    return { data: undefined, loading: true, error: undefined, client, key, variables: undefined, stale: false, errors: NO_ERRORS };
  };

  /** The client and the variables of the argument now; in a tracked scope, the client, the argument and the signals they read are followed. */
  const requestNow = () => variablesOf(isSignal(clients) ? clients.value : clients, isSignal(argument) ? argument.value : argument);
  /** The same, computed again when one of them changes: a read nobody observes depends on it. */
  const variablesNow = computed(requestNow);

  /**
   * What a read nobody observes depends on: the client, the argument, every signal the
   * variables read, and the cache. A `computed` nobody watches then reads again when one of
   * them changed, and sees the cache's data for the argument now. Such a read starts no
   * request: only a subscriber does.
   */
  const follow = () => {
    if (disposed || mocked) return;
    // Observed, a read depends on the client signal: a computed read in the batch that changed
    // the client (before the subscriber's effect runs) reads again, and its read switches
    // first, so it never takes the last client's data for the new one.
    if (active) return void (isSignal(clients) && clients.value);
    void cache.value;
    void variablesNow.value;
  };

  /** Brings the signals up to date with the cache while nothing observes them. */
  const sync = () => {
    if (computing) throw ownRead(artifact.name);
    if (disposed || mocked) return;
    if (active) return untracked(apply);
    const next = untracked(snapshot);
    if (!sameState(next, state)) publish(next);
    else state = next;
  };

  /** Why a subscriber's request is sent: it started, the client changed, or the arguments did. */
  const whyOf = (request: Request) => {
    const before = lastAsked;
    lastAsked = { client: request.client, variables: request.variables };
    if (before === undefined) return { reason: 'mount' as const, cause: { name: artifact.name } };
    if (before === null || before.client !== request.client) return { reason: 'client' as const, cause: { name: artifact.name } };
    const variables = changedNames(before.variables, request.variables);
    return variables.length ? { reason: changedBy(artifact, variables), cause: { name: artifact.name, variables } } : { reason: 'mount' as const, cause: { name: artifact.name } };
  };

  /** Requests the result of an argument's variables on the client now and follows it, while observed. */
  const switchTo = (request: Asked) => {
    const run = active;
    if (!run) return;
    if ('signedOut' in request) {
      // No client (signed out): nothing of the last one shows, and nothing is sent.
      run.current?.stop();
      run.current = undefined;
      letGo(() => true);
      // Nothing of the last client stays referenced: its client is torn down with its session.
      shown = undefined;
      if (lastAsked) lastAsked = null;
      publish(signedOut());
      return;
    }
    if ('thrown' in request) {
      run.current?.stop();
      run.current = undefined;
      publish({ ...state, data: undefined, loading: false, error: request.thrown, key: undefined, stale: false, errors: NO_ERRORS });
      return;
    }
    const { client, variables, param, key } = request;
    const current = run.current;
    if (current && current.client === client && current.key === key) {
      // The same request (or none, for two arguments that both skip it): only what the callback reads with the argument may differ.
      if (!sameParam(current.param, param)) {
        current.param = param;
        if (current.raw !== undefined) publish({ ...state, data: show(client, key, current.raw, param, current.variables), param });
      }
      return;
    }
    current?.stop();
    // Another client (sign-in, sign-out, another account): what was asked of the last one reaches nothing.
    if (state.client !== undefined && state.client !== client) {
      letGo((refetching) => refetching.client !== client);
      shown = undefined;
    }
    // The variables the snapshot showed this request's data with: the same data is the same object.
    const sent = holding(client, key) && state.variables ? state.variables : sentVariables(variables);
    const watched: Watched = { client, key, variables: sent, param, raw: undefined, errors: NO_ERRORS, loading: true, kept: undefined, open: false, stop: () => {} };
    run.current = watched;
    if (skippedBy(artifact, variables)) {
      // Nothing is sent for this argument: the definition reads the empty root, as the answer it has.
      watched.raw = emptyRoot(artifact);
      watched.loading = false;
      publish({ data: show(client, key, watched.raw, param, sent), loading: false, error: undefined, client, key, variables: sent, stale: false, errors: NO_ERRORS, param });
      return;
    }
    // A preload of this request stands in for the first request, as for a first render.
    const requested = createRequest(query, variables);
    let policy = options?.requestPolicy;
    const preload = preloaded(client, key);
    if (preload === 'failed') policy = 'network-only';
    else if (preload === 'ready') {
      const asked = requestPolicyOf(client, requested, options?.requestPolicy);
      if (asked === 'network-only' || asked === 'cache-and-network') policy = 'cache-first';
    }
    if (preload) consumePreload(client, key);
    let why: Parameters<typeof because>[0] = whyOf(request);
    if (parts) {
      // Seen from its first payload on (what Graphcache says of `hasNext` is not enough, see parts.ts).
      followParts(client);
      // What the cache hands out lacking a part (the first payloads urql's document cache kept of a
      // response torn down midway; Graphcache's read of what it has) is no answer, and nothing more
      // comes to it: with no request of it on its way, the network is asked (`stale`, `parts`).
      if (requestPolicyOf(client, requested, policy) !== 'network-only' && !readingNow(client, key) && partsMissing(client, key, artifact, readCache(client, query, variables, base))) {
        policy = 'network-only';
        why = { reason: 'stale', cause: { name: 'parts' } };
      }
    }
    const context = policy ? { ...base, requestPolicy: policy } : base;
    const previous = state;
    const stays = holds(previous, client, param, variables);
    // What stays on screen meanwhile: the optimistic layer patches it, and takes back what it lets go of.
    if (stays && shown && shown.value === previous.data) watched.kept = shown;

    const current_ = () => active === run && run.current === watched && !disposed;
    const unwatch = optimism.watch(client, {
      typenames: artifact.typenames,
      // What a mutation's result must carry for the query not to be asked again (see refetch-rule.ts).
      places: artifact,
      shown: () => (watched.raw !== undefined ? [[key, watched.raw] as const] : watched.kept ? [[watched.kept.key, watched.kept.raw] as const] : []),
      loading: (shownKey) => shownKey === key && watched.loading,
      // The request whose answer the live query shows next, in place of kept data or of nothing:
      // sent before a mutation that settles meanwhile, it may answer with data from before it.
      // One that failed is on its way no more (until a refetch, which loads again).
      replacing: () => (watched.raw === undefined && (!answered || watched.loading) ? [key] : []),
      changed: () => {
        if (!current_()) return;
        const kept = watched.raw === undefined && state.stale ? watched.kept : undefined;
        if (watched.raw === undefined && !kept) return;
        const value = kept ? show(kept.client, kept.key, kept.raw, kept.param, kept.variables) : show(client, key, watched.raw, watched.param, sent);
        if (value !== state.data) publish({ ...state, data: value });
      },
      reexecute: () => {
        void becauseUnless({ reason: 'stale', cause: { name: 'patch' } }, () => answerOrAsk(client, key, () => networkAnswer(client.query(query, variables, { ...base, requestPolicy: 'network-only' }))))
          .then((result) => optimism.answered(client, key, result));
        return true;
      },
    });
    let answered = false;
    /** The kept data left the screen: the overlays held over it alone may go (as when a component shows another request). */
    const letGoOfKept = () => {
      if (!watched.kept) return;
      watched.kept = undefined;
      optimism.moved(client);
    };
    const received = (answer: OperationResult) => {
      if (!current_()) return;
      // What a cache has of the query in part is no answer, unless it shows partial data: the
      // rest is on its way. Under `cache-only` it is not in the cache (see `cachePartial`).
      if (!partial && cachePartial(answer) && answer.operation.context.requestPolicy !== 'cache-only') return;
      // A response in parts (`hasNext`) answers only a first load, from the network, in the browser
      // (see parts.ts): its payloads show as they come. A refresh, a re-ask after a mutation, other
      // variables while data stays on screen and a server's read show what they bring once complete.
      if (answer.hasNext) {
        const fresh = watched.raw === undefined ? !watched.kept : watched.open;
        if (!parts || !fresh || answer.stale || answer.data == null || answer.operation.context.meta?.cacheOutcome === 'hit') return;
      }
      // The errors a cache kept the data of come back with it, and an answer with neither
      // data nor errors is a failure: the same code as every other way of running a query.
      const result = carried(client, partial ? answer : answerOf(answer));
      answered = true;
      optimism.received(client, key, result);
      watched.loading = !!(result.stale || (result as { fetching?: boolean }).fetching);
      watched.open = !!result.hasNext;
      const loadingNow = watched.loading;
      const failed = own(result.error);
      if (failed) {
        const failure = queryError(artifact, query, failed);
        if (result.data != null && partial) {
          // Data with errors: shown, with its errors, on a first load and a refresh alike.
          watched.raw = result.data;
          watched.errors = errorEntries(query, result.error);
          publish({ data: show(client, key, result.data, watched.param, sent, result), loading: loadingNow, error: failure, client, key, variables: sent, stale: false, errors: watched.errors, param: watched.param });
          letGoOfKept();
        } else if (watched.raw !== undefined) {
          // A refresh that failed keeps the data on screen.
          publish({ ...state, loading: loadingNow, error: failure });
        } else {
          // A first load that failed shows no data (strict, as everywhere).
          publish({ data: undefined, loading: loadingNow, error: failure, client, key, variables: undefined, stale: false, errors: NO_ERRORS });
          letGoOfKept();
        }
        return;
      }
      if (result.data == null) return;
      watched.raw = result.data;
      // Errors only its parts brought: their `<Later>`'s, listed with `partial`.
      watched.errors = partial && result.error ? errorEntries(query, result.error) : NO_ERRORS;
      publish({ data: show(client, key, result.data, watched.param, sent, result), loading: loadingNow, error: undefined, client, key, variables: sent, stale: false, errors: watched.errors, param: watched.param });
      letGoOfKept();
    };
    // Holds its key for as long as it is subscribed: a call site that leaves with the same key does not keep an ask back from it (see `holdOnScreen`).
    const onScreen = holdOnScreen(client, { live: true, request: { key } });
    const subscription = because(why, () => client.query(query, variables, context)).subscribe(received);
    watched.stop = () => {
      onScreen();
      subscription.unsubscribe();
      unwatch();
    };
    // The cache answered at once, or the subscriber went away meanwhile.
    if (!current_()) {
      if (run.current === watched || active !== run) watched.stop();
      return;
    }
    if (answered) return;
    publish(stays
      ? { ...previous, loading: true, stale: true }
      : { data: undefined, loading: true, error: undefined, client, key, variables: undefined, stale: false, errors: NO_ERRORS });
  };

  /** Switches to the client and variables now, when they changed since the last switch. */
  const apply = () => {
    const run = active;
    const next = run?.request.peek();
    if (!run || !next || next === run.seen) return;
    run.seen = next;
    switchTo(next);
  };

  /**
   * Follows the client, the argument and every signal the variables read: a change of any of
   * them runs the definition again, once per batch. Every read of the signals applies a
   * change first, so a reader that runs before this effect in the same batch never takes the
   * data of the old client or variables for the new ones. What switching reads is not followed.
   */
  const begin = () => {
    // Its own: what the variables read besides signals (a module object) is read again for each subscriber.
    const request = computed(requestNow);
    const run: Active = { unfollow: undefined, request, seen: undefined, current: undefined };
    active = run;
    lastAsked = undefined;
    run.unfollow = effect(() => {
      void request.value;
      untracked(apply);
    });
  };

  /** The `refetch()` calls on their way (see `Refetching`). */
  const refetches = new Set<Refetching>();
  /** Lets go of the refetches `which` picks: urql tears each request down when nothing else reads it, and each call rejects. */
  const letGo = (which: (refetching: Refetching) => boolean) => {
    for (const refetching of [...refetches]) {
      if (!which(refetching)) continue;
      refetches.delete(refetching);
      refetching.controller.abort();
    }
  };

  const end = () => {
    const run = active;
    if (!run) return;
    active = undefined;
    run.unfollow?.();
    run.current?.stop();
    run.current = undefined;
    letGo((refetching) => refetching.run === run);
  };

  const watched = () => {
    if (disposed) return;
    observers++;
    if (observers === 1 && !active && !mocked) begin();
  };
  const unwatched = () => {
    if (disposed) return;
    observers--;
    // Deferred: a subscriber that leaves and comes back in the same turn (React StrictMode,
    // a remount) must not request again. The last value stays readable.
    if (observers === 0) queueMicrotask(() => {
      if (observers === 0) end();
    });
  };

  const data = new Reading<unknown>(undefined, sync, follow, watched, unwatched);
  const loading = new Reading<boolean>(true, sync, follow, watched, unwatched);
  const error = new Reading<Error | undefined>(undefined, sync, follow, watched, unwatched);

  /**
   * `refetch(todo)`: asks the client now for the current argument again. The request belongs
   * to what asked: made while something subscribes, the last subscriber leaving lets go of
   * it; made while nothing does, `dispose()` does; another client (sign-out, another account)
   * lets go of it either way. Let go of, the promise rejects with an `AbortError`.
   */
  const refetch = (requestPolicy: NonNullable<RefetchOptions['requestPolicy']>, now = false): Promise<void> => {
    if (disposed || mocked) return Promise.resolve();
    // The variables now: a value they read that is not a signal (a module object) may have changed.
    const asked = untracked(() => variablesOf(clientNow(), currentArg()));
    // No client (signed out), or the variables threw: there is nothing to ask.
    if (!('key' in asked)) return Promise.resolve();
    if (active) {
      untracked(apply);
      if (active.current?.client !== asked.client || active.current.key !== asked.key) untracked(() => switchTo(asked));
    }
    const { client, key, variables, param } = asked;
    // Nothing is sent for this argument: there is nothing to refresh.
    if (skippedBy(artifact, variables)) return Promise.resolve();
    const refetching: Refetching = { controller: new AbortController(), client, run: active };
    refetches.add(refetching);
    // While nothing subscribes, nothing else sees the client change: this does, for as long as the request is on its way.
    const unfollowClient = isSignal(clients) && !active ? followClient(clients, client, () => letGo((each) => each === refetching)) : undefined;
    const signal = refetching.controller.signal;
    const why = currentReason() ?? { reason: 'refetch' as const, cause: { name: 'refetch' } };
    // What it resolves with answers a request sent after this client's last write (see ledger.ts).
    const since = lastWrite(client);
    const ask = () => abortableResult(because(why, () => client.query(query, variables, { ...base, requestPolicy })), signal, (result) => answeredSince(client, result, since));
    // A request of the key on its way (a poll, the cache asking again, a fetch elsewhere) sent
    // after this client's last write is shared: its answer, and nothing sent (as `refetch(query)`).
    const onItsWay = requestPolicy === 'network-only' && !now ? answerOnItsWay(client, key) : undefined;
    const answered = onItsWay ? untilAborted(onItsWay, signal).then((shared) => shared ?? ask()) : ask();
    return answered
      .finally(() => {
        refetches.delete(refetching);
        unfollowClient?.();
      })
      .then((answer) => {
        // Ended without an answer: another reader tore the request down.
        if (!answer) return;
        const result = carried(client, answer);
        optimism.answered(client, key, result);
        sync();
        const failed = own(result.error);
        if (!failed) return;
        const failure = queryError(artifact, query, failed);
        // What the refresh learned shows whether or not anything subscribes: a subscriber's
        // request got the same answer. With none, as for one: data with errors shows with
        // them (`partial`), else the data stays, and the error shows (until an answer without
        // errors: the cache is not read after a failure, see `readCache`).
        if (!active && !disposed && !mocked && holding(client, key)) {
          if (partial && result.data != null) {
            const sent = state.variables ?? sentVariables(variables);
            publish({ data: show(client, key, result.data, param, sent), loading: false, error: failure, client, key, variables: sent, stale: false, errors: errorEntries(query, result.error), param });
          } else publish({ ...state, loading: false, error: failure });
        }
        throw failure;
      });
  };

  // A preload that settles while nobody observes: the signals read the cache again.
  const stopPreloads = onPreload((from) => {
    if (from === clientNow()) sync();
  });
  // Anything else that fills the cache (api.fetch(), a component): what nobody observes reads it again when read.
  const stopAnswers = onNetworkAnswer((from) => {
    if (from === clientNow() && !active && !disposed) cache.value = cache.peek() + 1;
  });

  const result: Live<unknown> = {
    data,
    loading,
    error,
    dispose() {
      if (disposed) return;
      end();
      letGo(() => true);
      disposed = true;
      stopPreloads();
      stopAnswers();
      // Nothing is on its way any more: the signals settle on what they show.
      if (state.loading) publish({ ...state, loading: false });
    },
  };
  registerTarget(result, target);
  liveMocks.set(result, (next) => {
    if (disposed) return;
    if (next) {
      // What the test says, as it says it: no request, no cache, and the data as given (a fixture of mock()).
      end();
      mocked = next;
      publish({ data: next.data, loading: next.loading, error: next.error, key: undefined, variables: undefined, stale: false, errors: NO_ERRORS });
      return;
    }
    if (!mocked) return;
    mocked = undefined;
    shown = undefined;
    publish({ data: undefined, loading: true, error: undefined, key: undefined, variables: undefined, stale: false, errors: NO_ERRORS });
    // Back to the client: what observes it starts it again, what reads it later reads the cache.
    if (observers > 0) begin();
    else sync();
  });
  return result;
}

/** What `api.live()` returns for a feed definition: its pages as signals, and how to load the next one. */
export interface LiveFeed<T> {
  /** One entry per loaded page: what the page function returned for it; empty until the first page is in. */
  readonly pages: ReadonlySignal<readonly T[]>;
  /** Whether the next function gave a parameter for a page after the last one. */
  readonly hasMore: ReadonlySignal<boolean>;
  /** Whether the first page, or a page `loadMore()` asked for, is on its way. */
  readonly loading: ReadonlySignal<boolean>;
  /** What failed last, and during what (see `FeedError`); cleared when it is asked again. */
  readonly error: ReadonlySignal<FeedError | undefined>;
  /** Loads the next page. Never rejects; does nothing while loading, when there is none, or while nothing observes the feed. */
  loadMore(): Promise<void>;
  /** Does again what failed (`error.value.during`); nothing when nothing failed. Never rejects. */
  retry(): Promise<void>;
  /** Stops it for good (hot reload, tests): nothing is requested after this. */
  dispose(): void;
}

/**
 * What `api.live()` returns for a `{ previous }` feed definition (`definePages(page, { previous })`):
 * its pages in list order, the earliest loaded first, and the members of its direction.
 */
export interface LivePreviousFeed<T> {
  /** One entry per loaded page, in list order; empty until the first page is in. */
  readonly pages: ReadonlySignal<readonly T[]>;
  /** Whether `previous` gave a parameter for a page before the first one in `pages`. */
  readonly hasPrevious: ReadonlySignal<boolean>;
  /** Whether the first page, or a page `loadPrevious()` asked for, is on its way. */
  readonly loading: ReadonlySignal<boolean>;
  /** What failed last, and during what (see `FeedError`); cleared when it is asked again. */
  readonly error: ReadonlySignal<FeedError | undefined>;
  /** Loads the page before the first one. Never rejects; does nothing while loading, when there is none, or while nothing observes the feed. */
  loadPrevious(): Promise<void>;
  /** Does again what failed (`error.value.during`); nothing when nothing failed. Never rejects. */
  retry(): Promise<void>;
  /** Stops it for good (hot reload, tests): nothing is requested after this. */
  dispose(): void;
}

/** What the four signals of a live feed show, written together. */
interface FeedState {
  readonly pages: readonly unknown[];
  readonly hasMore: boolean;
  readonly loading: boolean;
  readonly error: FeedError | undefined;
  readonly errors: readonly QueryErrorEntry[];
  /** The pages of an earlier argument, kept while the new one's first page loads (`keepPrevious`), or pages that overlapped. */
  readonly stale: boolean;
}

const NO_PAGES: readonly unknown[] = Object.freeze([]);
const LOADING: FeedState = Object.freeze({ pages: NO_PAGES, hasMore: false, loading: true, error: undefined, errors: NO_ERRORS, stale: false });

/** What a live feed shows with no client (signed out), or disposed before its first page: nothing, and nothing on its way. */
const NOTHING: FeedState = Object.freeze({ ...LOADING, loading: false });

/** The page chain outside rendering: the one `startPages()` runs, with no hooks (see `runPages`). */
let outside: ReturnType<typeof createPages> | undefined;
const feedContexts = new WeakMap<Client, WeakMap<OperationArtifact, Partial<OperationContext>>>();
function outsidePages(): ReturnType<typeof createPages> {
  const rendering = (): never => {
    throw new Error('tactiql: a live feed does not render.');
  };
  if (outside) return outside;
  if (!features.pages) throw notInstalled('api.live() of a feed definition', '@tactiql/runtime/feeds', 'installFeeds()');
  return (outside = features.pages({
    useClient: rendering,
    useState: rendering,
    useEffect: rendering,
    useLayoutEffect: rendering,
    awaitResult: rendering,
    release: () => {},
    // Nothing rendered it: what is held of page one (a preload's, without a cache) is what its later answers bring.
    held: (client, key, listener) => ({ latest: undefined, stop: onAnswer(client, key, listener) }),
    handOut: (data, artifact, variables) => guardData(data, artifact, variables, true),
    queryContext: (client, artifact) => {
      let byArtifact = feedContexts.get(client);
      if (!byArtifact) feedContexts.set(client, (byArtifact = new WeakMap()));
      let context = byArtifact.get(artifact);
      if (!context) byArtifact.set(artifact, (context = withTypenames(artifact, undefined) ?? {}));
      return context;
    },
    toDocument,
    skipped: skippedBy,
    sameShape,
    parentErrors: () => undefined,
    parentStale: () => false,
    parentTag: () => undefined,
  }));
}

/**
 * `api.live(feedDefinition, arg)`: the definition's pages as signals. Lazy and shared like a
 * live query: the first subscriber starts it (its first page, from the cache or a preload when
 * there), the pages stay while anything observes them, and the last one leaving stops it (the
 * pages it showed stay readable; the next subscriber starts again at page one). The argument
 * is a value or a signal, and the client one or a signal of the current one: a change of
 * either, or of a signal the variables read, starts the feed again at page one; with
 * `keepPrevious` the pages of the previous argument stay meanwhile, stale.
 */
function liveFeed(clients: Clients, compiled: CompiledFeedDefinition, argument: unknown, options: LiveOptions | undefined): LiveFeed<unknown> {
  const { artifact } = compiled;
  const { next: chain, backward } = chainOfDefinition(compiled);
  const query = toDocument(artifact);
  const partial = !!options?.partial;
  const keep = !!options?.keepPrevious;
  const base = withTypenames(artifact, options?.context);
  let state: FeedState = LOADING;
  let observers = 0;
  let disposed = false;
  let computing = false;
  let mocked: MockedState | undefined;
  /** The feed running while observed, and what it runs for. */
  let current: { client: Client; key: number; arg: unknown; run: PagesRun } | undefined;
  /** Stops following the client, the argument and the signals the variables read. */
  let unfollow: (() => void) | undefined;
  /** What the last run asked, to tell why the next one's first page is sent. */
  let lastAsked: { client: Client; variables: Record<string, unknown> } | undefined;

  const publish = (next: FeedState) => {
    if (next === state) return;
    state = next;
    batch(() => {
      pages.write(next.pages);
      hasMore.write(next.hasMore);
      loading.write(next.loading);
      error.write(next.error);
    });
  };

  /** What the running feed shows now; the previous argument's pages while its first page loads (`keepPrevious`). */
  const update = () => {
    const run = current;
    if (!run || disposed || mocked) return;
    let view: PagesView;
    try {
      view = run.run.read();
    } catch (thrown) {
      refreshing.write(false);
      // A page function or the next function threw: the feed shows why.
      publish({ ...state, loading: false, error: feedError(artifact, query, new CombinedError({ networkError: thrown instanceof Error ? thrown : new Error(String(thrown)) }), 'page') });
      return;
    }
    if (!view.values) {
      // The first page is on its way, or failed: the previous argument's pages stay, stale (`keepPrevious`).
      const kept = keep && state.pages.length && !view.error ? { ...state, loading: true, stale: true } : undefined;
      refreshing.write(false);
      publish(kept ?? { pages: NO_PAGES, hasMore: false, loading: view.loading, error: view.error, errors: NO_ERRORS, stale: false });
      return;
    }
    refreshing.write(view.refreshing);
    const same = state.pages === view.values && state.hasMore === view.hasMore && state.loading === view.loading && state.error === view.error &&
      state.stale === view.stale && state.errors === view.errors;
    if (!same) publish({ pages: view.values, hasMore: view.hasMore, loading: view.loading, error: view.error, errors: view.errors, stale: view.stale });
  };

  /** The callbacks of the feed for an argument: what the compiled definition does with a page parameter. */
  const callbacksOf = (arg: unknown) => ({
    variables: (param: unknown) => compiled.variables(param, arg) as readonly [Record<string, unknown>, unknown],
    page: (root: unknown, param: unknown) => compiled.read(root, param, arg),
    next: (page: unknown, param: unknown) => chain(page, param),
  });

  /** Starts the feed for a client and an argument, unless it runs for them already. */
  const switchTo = (client: Client | null, arg: unknown, asked: { variables: Record<string, unknown>; key: number } | { thrown: Error } | undefined) => {
    if (disposed || mocked) return;
    if (current && client === current.client && asked && 'key' in asked && asked.key === current.key && sameParam(arg, current.arg)) return;
    current?.run.stop();
    current = undefined;
    if (!client) {
      lastAsked = undefined;
      publish(NOTHING);
      return;
    }
    if (!asked || 'thrown' in asked) {
      publish({ ...NOTHING, error: asked && feedError(artifact, query, new CombinedError({ networkError: asked.thrown }), 'arguments') });
      return;
    }
    // Why its first page is sent: it started, the client changed, or the arguments did.
    const before = lastAsked;
    lastAsked = { client, variables: asked.variables };
    const why = before === undefined
      ? { reason: 'mount' as const, cause: { name: artifact.name } }
      : before.client !== client
        ? { reason: 'client' as const, cause: { name: artifact.name } }
        : (() => { const changed = changedNames(before.variables, asked.variables); return { reason: changedBy(artifact, changed), cause: { name: artifact.name, variables: changed } }; })();
    if (!keep || before?.client !== client) publish(LOADING);
    // A preload of the first page stands in for its request; one that failed is asked again.
    const preload = preloaded(client, asked.key);
    if (preload) consumePreload(client, asked.key);
    const policy = preload === 'failed' ? 'network-only' : options?.requestPolicy;
    const context = policy ? { ...base, requestPolicy: policy } : base;
    const entry = { client, key: asked.key, arg, run: undefined as unknown as PagesRun };
    current = entry;
    entry.run = because(why, () => outsidePages().runPages(client, artifact, callbacksOf(arg), partial, context, () => {
      if (current === entry) update();
    }, backward, callDirectives(options)));
    entry.run.adopt(result);
    if (current === entry) update();
  };

  /** The client and the first page's variables now; in the effect, what they read is followed. */
  const askedNow = (client: Client | null, arg: unknown) => {
    if (!client) return undefined;
    computing = true;
    try {
      directivesOf(client);
      const [variables] = pageVariables(client, compiled, undefined, arg, callDirectives(options));
      return { variables, key: createRequest(query, variables).key };
    } catch (thrown) {
      return { thrown: thrown instanceof Error ? thrown : new Error(String(thrown)) };
    } finally {
      computing = false;
    }
  };

  const begin = () => {
    unfollow = effect(() => {
      const client = isSignal(clients) ? clients.value : clients;
      const arg = isSignal(argument) ? argument.value : argument;
      const asked = askedNow(client, arg);
      untracked(() => switchTo(client, arg, asked));
    });
  };

  const end = () => {
    unfollow?.();
    unfollow = undefined;
    current?.run.stop();
    current = undefined;
    lastAsked = undefined;
    refreshing.write(false);
    // Nothing is on its way any more: the pages shown stay readable.
    if (state.loading) publish({ ...state, loading: false });
  };

  const sync = () => {
    if (computing) throw ownRead(artifact.name);
  };
  const watched = () => {
    if (disposed) return;
    observers++;
    if (observers === 1 && !unfollow && !mocked) begin();
  };
  const unwatched = () => {
    if (disposed) return;
    observers--;
    // Deferred, as for a live query: a subscriber that leaves and comes back in the same turn keeps the feed.
    if (observers === 0) queueMicrotask(() => {
      if (observers === 0) end();
    });
  };
  const noFollow = () => {};
  const pages = new Reading<readonly unknown[]>(NO_PAGES, sync, noFollow, watched, unwatched);
  const hasMore = new Reading<boolean>(false, sync, noFollow, watched, unwatched);
  const loading = new Reading<boolean>(true, sync, noFollow, watched, unwatched);
  const error = new Reading<FeedError | undefined>(undefined, sync, noFollow, watched, unwatched);
  /** `isRefreshing(feed)`, not a member of the feed: a page it shows is asked for again (not by `loadMore()` nor a poll). */
  const refreshing = new Reading<boolean>(false, sync, noFollow, watched, unwatched);

  const more = () => (current && !mocked ? current.run.loadMore() : Promise.resolve());
  const members = {
    pages,
    loading,
    error,
    retry: () => (current && !mocked ? current.run.retry() : Promise.resolve()),
    dispose() {
      if (disposed) return;
      end();
      disposed = true;
    },
  };
  // A `{ previous }` feed: the members of its direction (its pages come in list order, see `runPages`).
  const result = (backward
    ? { ...members, hasPrevious: hasMore, loadPrevious: more } satisfies LivePreviousFeed<unknown>
    : { ...members, hasMore, loadMore: more } satisfies LiveFeed<unknown>) as LiveFeed<unknown>;
  registerTarget(result, {
    // `refetch(feed)`: every loaded page again, from the first; the pages stay until they are in.
    refetch: (requestPolicy) => (current && !mocked ? current.run.refetch(requestPolicy) : Promise.resolve()),
    errors: () => state.errors,
    stale: () => state.stale,
    refreshing: () => refreshing.value,
  });
  liveMocks.set(result, (next) => {
    if (disposed) return;
    if (next) {
      // What the test says, as it says it: the pages given, no request.
      unfollow?.();
      unfollow = undefined;
      current?.run.stop();
      current = undefined;
      mocked = next;
      refreshing.write(false);
      const given = Array.isArray(next.data) ? (next.data as readonly unknown[]) : NO_PAGES;
      publish({ pages: given, hasMore: false, loading: next.loading, error: next.error as FeedError | undefined, errors: NO_ERRORS, stale: false });
      return;
    }
    if (!mocked) return;
    mocked = undefined;
    publish(LOADING);
    if (observers > 0) begin();
  });
  return result;
}

/**
 * Calls `changed` once the signal holds another client than `client`, until the returned
 * function stops it: what a request on its way follows while nothing else does.
 */
function followClient(clients: ReadonlySignal<Client | null>, client: Client, changed: () => void): () => void {
  let stop: (() => void) | undefined;
  let done = false;
  stop = effect(() => {
    if (clients.value === client || done) return;
    done = true;
    untracked(changed);
    queueMicrotask(() => stop?.());
  });
  return () => {
    done = true;
    stop?.();
  };
}

/** The names of the variables that differ between two requests (`arguments`, as for components). */
function changedNames(before: Record<string, unknown>, now: Record<string, unknown>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((name) => JSON.stringify(before[name]) !== JSON.stringify(now[name]));
}

/** `[arg, options]` of a call that takes the definition's argument only when it has one. */
function split(definition: CompiledDefinition, rest: readonly unknown[]): [arg: unknown, options: LiveOptions | undefined] {
  return (definition.arity ? [rest[0], rest[1]] : [undefined, rest[0]]) as [unknown, LiveOptions | undefined];
}

/**
 * `connect(client)` with signals: the core api of the client, which also has `live`. The
 * same client gives the same object, shared with components and the core `connect`;
 * `connect({ url })` makes the client, as the core one does.
 *
 * `connect(signal)` takes a signal of the client instead (`computed(() => token.value ?
 * createClient(token.value) : null)`): an api that follows it (sign-in, sign-out, another
 * account). See `sessionApi`.
 */
export function connect(client: Client | ConnectOptions, given?: { readonly directives?: DirectiveValues }): SignalsApi;
export function connect(client: ReadonlySignal<Client | null>): SessionApi;
export function connect(client: Client | ConnectOptions | ReadonlySignal<Client | null>, given?: { readonly directives?: DirectiveValues }): SignalsApi | SessionApi;
export function connect(client: Client | ConnectOptions | ReadonlySignal<Client | null>, given?: { readonly directives?: DirectiveValues }): SignalsApi | SessionApi {
  if (isSignal(client)) return sessionApi(client as ReadonlySignal<Client | null>);
  const api = connectCore(client as Client | ConnectOptions, given) as Api & { live?: SignalsApi['live'] };
  // Given options, the core made the client: the live queries run on that one.
  const made = api.client;
  api.live ??= ((definition: unknown, ...rest: unknown[]) => {
    const [compiled, arg, options] = liveArgs(definition, rest);
    return isFeedDefinition(compiled) ? liveFeed(made, compiled, arg, options) : live(made, compiled, arg, options);
  }) as SignalsApi['live'];
  return api as SignalsApi;
}

/** The definition, argument and options of `live(definition, arg?, options?)`. */
function liveArgs(definition: unknown, rest: readonly unknown[]): [CompiledDefinition | CompiledFeedDefinition, unknown, LiveOptions | undefined] {
  if (isFeedDefinition(definition)) return [definition, rest[0], rest[1] as LiveOptions | undefined];
  if (!isDefinition(definition)) {
    throw new Error(
      'tactiql: live() takes a definition, export const name = defineQuery((query, arg) => ...), and was given something else. ' +
        'Pass the definition by its name, and make sure the tactiql compiler runs on the module that defines it.',
    );
  }
  const [arg, options] = split(definition, rest);
  return [definition, arg, options];
}

/** What `connect(signal)` returns: the api of the client the signal holds now, which follows it. */
export interface SessionApi extends Omit<SignalsApi, 'client'> {
  /** The client now; `null` while the signal holds none (signed out). Read in an effect, it is followed. */
  readonly client: Client | null;
}

const sessions = new WeakMap<object, SessionApi>();

/** What a call that needs a client rejects with while the signal holds none. */
function noClient(what: string): Error {
  return new Error(
    `tactiql: ${what} needs a client, and the signal connect() was given holds null (signed out). It is not kept for the next ` +
      'client: call it once there is one (after sign-in), or check api.client first.',
  );
}

/** What a call on its way when the client changed rejects with: its answer belongs to the last session. */
function switched(): DOMException {
  return new DOMException(
    'tactiql: the client changed (sign-in, sign-out or another account) while this was on its way: its answer belongs to the ' +
      'last session and reaches nothing.',
    'AbortError',
  );
}

/**
 * Runs `start` with a signal that aborts when `signal` does or when the client changes, so
 * that a call on its way at a switch rejects as an aborted call does and lets go of its request.
 */
function untilSwitch<T>(clients: ReadonlySignal<Client | null>, client: Client, signal: AbortSignal | undefined, start: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const fromCaller = () => controller.abort(signal!.reason);
  if (signal?.aborted) controller.abort(signal.reason);
  else signal?.addEventListener('abort', fromCaller, { once: true });
  const stop = followClient(clients, client, () => controller.abort(switched()));
  return start(controller.signal).finally(() => {
    stop();
    signal?.removeEventListener('abort', fromCaller);
  });
}

/** `options` with `signal` in place of the caller's. */
const withSignal = <O extends { signal?: AbortSignal | undefined } | undefined>(options: O, signal: AbortSignal) => ({ ...options, signal });

/**
 * `connect(signal)`: an api whose client is the signal's value now. The same signal gives the same object.
 *
 * - `live` and `watch` follow the client: at a switch they show nothing of the last client
 *   (no data, no error, no optimistic value, not with `keepPrevious`), in the same batch;
 *   loading when there is a client, not loading for `null` (nothing is sent).
 * - `fetch`, `query`, `preload`, mutations and subscriptions use the client current when
 *   called. With `null`, `preload` resolves without sending and the others reject (nothing
 *   is kept for the next client). `fetch` and `query` on their way at a switch reject as for
 *   an aborted `signal`, and a subscription ends with that error (its stream closed at the
 *   switch, what it buffered dropped). A mutation on its way
 *   settles on its client, with its refetches and optimistic values (which nothing shows any
 *   more): code after `await` may run in the next session.
 */
function sessionApi(clients: ReadonlySignal<Client | null>): SessionApi {
  const known = sessions.get(clients);
  if (known) return known;
  registerSession(clients);
  /** The api of the client now, or what to reject with. */
  const current = (what: string): Api | Error => {
    const client = clients.peek();
    return client ? connectCore(client) : noClient(what);
  };
  const api: SessionApi = {
    get client() {
      return clients.value;
    },
    live: ((definition: unknown, ...rest: unknown[]) => {
      const [compiled, arg, options] = liveArgs(definition, rest);
      return isFeedDefinition(compiled) ? liveFeed(clients, compiled, arg, options) : live(clients, compiled, arg, options);
    }) as SignalsApi['live'],
    preload: (definition, ...rest) => {
      const client = clients.peek();
      // A route loader must not throw: with no client there is nothing to preload.
      return client ? connectCore(client).preload(definition, ...rest) : Promise.resolve();
    },
    fetch: (definition, ...rest) => {
      const core = current('api.fetch()');
      if (core instanceof Error) return Promise.reject(core);
      const arity = isDefinition(definition) && definition.arity;
      const options = (arity ? rest[1] : rest[0]) as FetchOptions | undefined;
      return untilSwitch(clients, core.client, options?.signal, (signal) =>
        core.fetch(definition, ...(arity ? [rest[0], withSignal(options, signal)] : [withSignal(options, signal)])));
    },
    pages: (definition, ...rest) => {
      // The pages of the client current at the call, all of them (as api.fetch() finishes on the client it started on).
      const core = current('api.pages()');
      if (core instanceof Error) {
        return { [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(core) }) };
      }
      return core.pages(definition, ...rest);
    },
    query: (artifact, variables, read, options) => {
      const core = current('api.query()');
      if (core instanceof Error) return Promise.reject(core);
      return untilSwitch(clients, core.client, options?.signal, (signal) => core.query(artifact, variables, read, withSignal(options, signal)));
    },
    watch: (definition, ...rest) => {
      if (!isDefinition(definition)) throw new Error('tactiql: watch() takes a definition, export const name = defineQuery((query, arg) => ...), and was given something else.');
      let arg = definition.arity ? rest[0] : undefined;
      const listener = (definition.arity ? rest[1] : rest[0]) as (state: WatchState<unknown>) => void;
      if (typeof listener !== 'function') throw new Error('tactiql: watch() takes a listener function after the definition and its argument.');
      let inner: Watching | undefined;
      let first = true;
      let stopped = false;
      // Each client (and none) in turn: the listener hears the new one start, never the last one's data.
      const stop = effect(() => {
        const client = clients.value;
        untracked(() => {
          inner?.();
          inner = undefined;
          const followed = !first;
          first = false;
          if (!client) return listener({ data: undefined, loading: false, error: undefined });
          const startedWith = arg;
          const start = () => connectCore(client).watch(definition, ...(definition.arity ? [startedWith, listener] : [listener]));
          const watching = followed ? because({ reason: 'client', cause: { name: definition.artifact.name } }, start) : start();
          // The core watch calls the listener before it returns: a `stop()` or `update()` made
          // there (hearing the switch) is for the watch that just started.
          if (stopped) return watching();
          inner = watching;
          if (arg !== startedWith) watching.update(arg);
        });
      });
      return Object.assign(() => {
        stopped = true;
        stop();
        inner?.();
        inner = undefined;
      }, {
        update(next: unknown) {
          arg = next;
          inner?.update(next);
        },
      });
    },
    accept: (result, options) => {
      // Nothing is on screen without a client.
      clients.peek() && connectCore(clients.peek()!).accept(result, options);
    },
    setDirectives: (values) => {
      // The client now: one made later (another account) gets the values it is made with.
      const client = clients.peek();
      if (!client) throw noClient('api.setDirectives()');
      connectCore(client).setDirectives(values);
    },
    mutation: ((...args: Parameters<Api['mutation']>) => {
      const core = current('A mutation');
      return core instanceof Error ? Promise.reject(core) : core.mutation(...args);
    }) as Api['mutation'],
    subscription: ((...args: Parameters<Api['subscription']>) => {
      const client = clients.peek();
      if (!client) return failing(noClient('A subscription'));
      return untilSwitchStream(clients, client, connectCore(client).subscription(...args));
    }) as Api['subscription'],
  };
  sessions.set(clients, api);
  return api;
}

/** An async iterable whose first step rejects with `error`. */
function failing(error: Error): AsyncIterable<never> {
  return { [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(error) }) };
}

/**
 * A subscription's events until the client changes. At the switch its stream is let go of
 * at once (the transport unsubscribed, what it buffered dropped, also when nobody reads),
 * and every read on its way or made after rejects with the `switched` error: nothing of the
 * last session reaches the next one.
 */
function untilSwitchStream<T>(clients: ReadonlySignal<Client | null>, client: Client, events: AsyncIterable<T>): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      const iterator = events[Symbol.asyncIterator]();
      let over = false;
      /** Reads on their way: they reject at the switch. */
      const waiting = new Set<(error: unknown) => void>();
      const stop = followClient(clients, client, () => {
        over = true;
        void iterator.return?.();
        for (const reject of [...waiting]) reject(switched());
        waiting.clear();
      });
      return {
        next: () => {
          if (over) return Promise.reject(switched());
          return new Promise<IteratorResult<T>>((resolve, reject) => {
            waiting.add(reject);
            iterator.next().then(
              (step) => {
                waiting.delete(reject);
                if (step.done) stop();
                resolve(step);
              },
              (error: unknown) => {
                waiting.delete(reject);
                stop();
                reject(error);
              },
            );
          });
        },
        return: async (value?: unknown) => {
          stop();
          await iterator.return?.();
          return { done: true as const, value: value as T };
        },
      };
    },
  };
}

const NOT_A_TARGET =
  'takes what api.live() returned, or its data, and this is something else. Pass the live query itself: refetch(todo).';

/** `refetch(live)` for a runtime without a view library: asks the network for the live query's current argument again. */
export function refetch(target: unknown, options?: RefetchOptions): Promise<void> {
  const found = targetOf(target);
  if (!found) throw new Error(`tactiql: refetch() ${NOT_A_TARGET}`);
  return found.refetch(options?.requestPolicy ?? 'network-only');
}

/** The errors of the result a live query's data came from (`partial: true` only). */
export function errorsOf(target: unknown): readonly QueryErrorEntry[] {
  return targetOf(target)?.errors() ?? NO_ERRORS;
}

/** Whether a live query started with `keepPrevious: true` shows the data of an earlier argument. */
export function isStale(target: unknown): boolean {
  return targetOf(target)?.stale() ?? false;
}

/** Whether the network is being asked again for the data a live query shows, not by a poll: `loading` with its data shown. */
export function isRefreshing(target: unknown): boolean {
  return targetOf(target)?.refreshing?.() ?? false;
}
