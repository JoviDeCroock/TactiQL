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
import { createRequest, type Client, type OperationContext, type OperationResult } from '@urql/core';
import {
  carried,
  connect as connectCore,
  answerOf,
  cachePartial,
  abortableResult,
  consumePreload,
  emptyRoot,
  isDefinition,
  onNetworkAnswer,
  onPreload,
  preloaded,
  readCache,
  registerTarget,
  requestPolicyOf,
  sameShape,
  skippedBy,
  targetOf,
  type Api,
  type CompiledDefinition,
  type Target,
} from './client.ts';
import type { ConnectOptions } from './hydration.ts';
import { errorEntries, NO_ERRORS, queryError } from './errors.ts';
import { guardData, liveMocks, markStale, sentVariables, type MockedState } from './guard.ts';
import { toDocument, withTypenames, type QueryErrorEntry, type RefetchOptions } from './index.ts';
import * as optimism from './optimistic.ts';
import { sameParam } from './pages.ts';

export { defineQuery, isDefinition } from './client.ts';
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
  live(definition: unknown, ...rest: unknown[]): Live<unknown>;
}

/** What the three signals show, written together. */
interface State {
  readonly data: unknown;
  readonly loading: boolean;
  readonly error: Error | undefined;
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
  /** The variables now: computed again when the argument or a signal they read changes. */
  request: ReadonlySignal<Request | { thrown: Error }>;
  /** The value of `request` last switched to. */
  seen: Request | { thrown: Error } | undefined;
  current: Watched | undefined;
  /** The requests of `refetch()` calls made meanwhile: let go of when the last subscriber leaves. */
  refetches: Set<AbortController>;
}

/** The variables of an argument, what the definition's callback reads with, and the request's key. */
interface Request {
  variables: Record<string, unknown>;
  param: unknown;
  key: number;
}

/** The request of one argument, while observed. */
interface Watched {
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
  stop(): void;
}

/** A shown value, kept so the same data is the same object (signals compare with `===`). */
interface Shown {
  key: number;
  raw: unknown;
  patched: unknown;
  param: unknown;
  variables: Record<string, unknown>;
  value: unknown;
}

/**
 * The error of variables that read the live query computing them: a query cannot depend on
 * its own result (the compiler rejects it, NOGQL1149; this stops what it could not see).
 */
function ownRead(name: string): Error {
  return new Error(
    `nogql: the variables of ${name} read the live query that runs it (its data, loading or error), and a query cannot depend on its ` +
      'own result. Make a second definition that takes the value as its argument and run it on the first one\'s data: ' +
      'api.live(second, computed(() => current.data.value?.count)).',
  );
}

function live(client: Client, compiled: CompiledDefinition, argument: unknown, options: LiveOptions | undefined): Live<unknown> {
  const { artifact } = compiled;
  const query = toDocument(artifact);
  const partial = !!options?.partial;
  const keep = !!options?.keepPrevious;
  const base = withTypenames(artifact, options?.context);
  let active: Active | undefined;
  let observers = 0;
  let disposed = false;
  let state: State = { data: undefined, loading: true, error: undefined, key: undefined, variables: undefined, stale: false, errors: NO_ERRORS };
  let shown: Shown | undefined;
  /** Set while the variables are computed: a read of this live query's own signals then throws instead of looping. */
  let computing = false;
  /** What a test put in the signals (`mockLive()` of `@nogql/runtime/testing`): nothing is requested meanwhile. */
  let mocked: MockedState | undefined;
  /**
   * Written when the cache may have changed while nothing observes the live query: every
   * read nobody observes depends on it, so a `computed` nobody watches reads the cache again.
   */
  const cache = new Signal(0);

  /** The argument now: a signal's value is read without subscribing to it. */
  const currentArg = () => (isSignal(argument) ? argument.peek() : argument);

  /** What the definition reads of a result, with optimistic values: the same object for the same data. */
  const show = (key: number, raw: unknown, param: unknown, variables: Record<string, unknown>) => {
    // A cache that builds new objects for each read (Graphcache) gives equal data for the same request: shown as before.
    if (shown && shown.raw !== raw && shown.variables === variables && sameParam(shown.raw, raw)) raw = shown.raw;
    const patched = optimism.patch(client, key, raw, artifact.nullable);
    if (shown && shown.raw === raw && shown.patched === patched && shown.variables === variables && sameParam(shown.param, param)) return shown.value;
    const value = compiled.read(guardData(patched, artifact, variables, true), param);
    shown = { key, raw, patched, param, variables, value };
    return value;
  };

  /**
   * The data a state shows, with the overlays pending now: what is kept on screen while
   * something else loads (`keepPrevious`, the argument's data while new variables load, a
   * failed refresh) is the server's data with them, never with one that has let go since.
   */
  const reshown = (from: State): unknown =>
    shown && shown.value === from.data ? show(shown.key, shown.raw, shown.param, shown.variables) : from.data;

  const target: Target = {
    refetch: (requestPolicy) => refetch(requestPolicy),
    errors: () => state.errors,
    stale: () => state.stale,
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

  /**
   * The variables of an argument, or the error computing them threw (a default, or a read of
   * this live query's own signals). Inside an effect, the signals they read are followed.
   */
  const variablesOf = (arg: unknown): Request | { thrown: Error } => {
    computing = true;
    try {
      const [variables, param] = compiled.variables(compiled.arity ? arg : undefined);
      return { variables, param, key: createRequest(query, variables).key };
    } catch (thrown) {
      return { thrown: thrown instanceof Error ? thrown : new Error(String(thrown)) };
    } finally {
      computing = false;
    }
  };

  /**
   * Whether the data on screen stays, marked stale, while the request of other variables
   * loads: the argument is the same (a signal only the variables read changed: the data is
   * still that argument's), or `keepPrevious` keeps it and the new variables select the
   * same fields.
   */
  const holds = (previous: State, param: unknown, variables: Record<string, unknown>) =>
    previous.data !== undefined && previous.variables !== undefined && !previous.error &&
    (sameParam(previous.param, param) || (keep && sameShape(artifact, previous.variables, variables)));

  /** What nobody observing it shows: what the cache has for the current argument, else what was last shown. */
  const snapshot = (): State => {
    const request = variablesOf(currentArg());
    if ('thrown' in request) return { ...state, data: undefined, loading: false, error: request.thrown, key: undefined, stale: false, errors: NO_ERRORS };
    const { variables, param, key } = request;
    const sent = state.key === key && state.variables ? state.variables : sentVariables(variables);
    if (skippedBy(artifact, variables)) {
      // Nothing is sent for this argument: the definition reads the empty root with it.
      return { data: show(key, emptyRoot(artifact), param, sent), loading: false, error: undefined, key, variables: sent, stale: false, errors: NO_ERRORS, param };
    }
    // With the errors a cache kept the data of (see `carried`); nothing after a failure, which asks again.
    const cached = readCache(client, query, variables, base);
    // What a cache has of the query in part is not in the cache, unless it shows partial data (see `cachePartial`).
    if (cached && cached.data != null && (!cached.error || partial) && (partial || !cachePartial(cached))) {
      const errors = partial ? errorEntries(query, cached.error) : NO_ERRORS;
      return { data: show(key, cached.data, param, sent), loading: false, error: undefined, key, variables: sent, stale: false, errors, param };
    }
    if (state.key === key) return { ...state, data: reshown(state) };
    if (holds(state, param, variables)) return { ...state, data: reshown(state), loading: true, stale: true };
    return { data: undefined, loading: true, error: undefined, key, variables: undefined, stale: false, errors: NO_ERRORS };
  };

  /** The variables of the argument now; in a tracked scope, the argument and the signals they read are followed. */
  const requestNow = () => variablesOf(isSignal(argument) ? argument.value : argument);
  /** The same, computed again when one of them changes: a read nobody observes depends on it. */
  const variablesNow = computed(requestNow);

  /**
   * What a read nobody observes depends on: the argument, every signal the variables read,
   * and the cache. A `computed` nobody watches then reads again when one of them changed,
   * and sees the cache's data for the argument now. Such a read starts no request: only a
   * subscriber does.
   */
  const follow = () => {
    if (active || disposed || mocked) return;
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

  /** Requests the result of an argument's variables and follows it, while observed. */
  const switchTo = (request: Request | { thrown: Error }) => {
    const run = active;
    if (!run) return;
    if ('thrown' in request) {
      run.current?.stop();
      run.current = undefined;
      publish({ ...state, data: undefined, loading: false, error: request.thrown, key: undefined, stale: false, errors: NO_ERRORS });
      return;
    }
    const { variables, param, key } = request;
    const current = run.current;
    if (current && current.key === key) {
      // The same request (or none, for two arguments that both skip it): only what the callback reads with the argument may differ.
      if (!sameParam(current.param, param)) {
        current.param = param;
        if (current.raw !== undefined) publish({ ...state, data: show(key, current.raw, param, current.variables), param });
      }
      return;
    }
    current?.stop();
    // The variables the snapshot showed this request's data with: the same data is the same object.
    const sent = state.key === key && state.variables ? state.variables : sentVariables(variables);
    const watched: Watched = { key, variables: sent, param, raw: undefined, errors: NO_ERRORS, loading: true, kept: undefined, stop: () => {} };
    run.current = watched;
    if (skippedBy(artifact, variables)) {
      // Nothing is sent for this argument: the definition reads the empty root, as the answer it has.
      watched.raw = emptyRoot(artifact);
      watched.loading = false;
      publish({ data: show(key, watched.raw, param, sent), loading: false, error: undefined, key, variables: sent, stale: false, errors: NO_ERRORS, param });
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
    const context = policy ? { ...base, requestPolicy: policy } : base;
    const previous = state;
    const stays = holds(previous, param, variables);
    // What stays on screen meanwhile: the optimistic layer patches it, and takes back what it lets go of.
    if (stays && shown && shown.value === previous.data) watched.kept = shown;

    const current_ = () => active === run && run.current === watched && !disposed;
    const unwatch = optimism.watch(client, {
      typenames: artifact.typenames,
      shown: () => (watched.raw !== undefined ? [[key, watched.raw] as const] : watched.kept ? [[watched.kept.key, watched.kept.raw] as const] : []),
      loading: (shownKey) => shownKey === key && watched.loading,
      // The request whose answer the live query shows next, in place of kept data or of nothing:
      // sent before a mutation that settles meanwhile, it may answer with data from before it.
      replacing: () => (watched.raw === undefined ? [key] : []),
      changed: () => {
        if (!current_()) return;
        const kept = watched.raw === undefined && state.stale ? watched.kept : undefined;
        if (watched.raw === undefined && !kept) return;
        const value = kept ? show(kept.key, kept.raw, kept.param, kept.variables) : show(key, watched.raw, watched.param, sent);
        if (value !== state.data) publish({ ...state, data: value });
      },
      reexecute: () => {
        void client.query(query, variables, { ...base, requestPolicy: 'network-only' }).toPromise()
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
      // The errors a cache kept the data of come back with it, and an answer with neither
      // data nor errors is a failure: the same code as every other way of running a query.
      const result = carried(client, partial ? answer : answerOf(answer));
      answered = true;
      optimism.received(client, key, result);
      watched.loading = !!(result.stale || (result as { fetching?: boolean }).fetching);
      const loadingNow = watched.loading;
      if (result.error) {
        const failure = queryError(artifact, query, result.error);
        if (result.data != null && partial) {
          // Data with errors: shown, with its errors, on a first load and a refresh alike.
          watched.raw = result.data;
          watched.errors = errorEntries(query, result.error);
          publish({ data: show(key, result.data, watched.param, sent), loading: loadingNow, error: failure, key, variables: sent, stale: false, errors: watched.errors, param: watched.param });
          letGoOfKept();
        } else if (watched.raw !== undefined) {
          // A refresh that failed keeps the data on screen.
          publish({ ...state, loading: loadingNow, error: failure });
        } else {
          // A first load that failed shows no data (strict, as everywhere).
          publish({ data: undefined, loading: loadingNow, error: failure, key, variables: undefined, stale: false, errors: NO_ERRORS });
          letGoOfKept();
        }
        return;
      }
      if (result.data == null) return;
      watched.raw = result.data;
      watched.errors = NO_ERRORS;
      publish({ data: show(key, result.data, watched.param, sent), loading: loadingNow, error: undefined, key, variables: sent, stale: false, errors: NO_ERRORS, param: watched.param });
      letGoOfKept();
    };
    const subscription = client.query(query, variables, context).subscribe(received);
    watched.stop = () => {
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
      : { data: undefined, loading: true, error: undefined, key, variables: undefined, stale: false, errors: NO_ERRORS });
  };

  /** Switches to the variables now, when they changed since the last switch. */
  const apply = () => {
    const run = active;
    const next = run?.request.peek();
    if (!run || !next || next === run.seen) return;
    run.seen = next;
    switchTo(next);
  };

  /**
   * Follows the argument and every signal the variables read: a change of any of them runs
   * the definition again, once per batch. Every read of the signals applies a change first,
   * so a reader that runs before this effect in the same batch never takes the data of the
   * old variables for the new ones. What switching reads is not followed.
   */
  const begin = () => {
    // Its own: what the variables read besides signals (a module object) is read again for each subscriber.
    const request = computed(requestNow);
    const run: Active = { unfollow: undefined, request, seen: undefined, current: undefined, refetches: new Set() };
    active = run;
    run.unfollow = effect(() => {
      void request.value;
      untracked(apply);
    });
  };

  /** The requests of `refetch()` calls made while nothing subscribed: let go of by `dispose()`. */
  const refetches = new Set<AbortController>();
  /** Lets go of refetch requests nothing waits on any more: urql tears each down when nothing else reads it. */
  const letGo = (requests: Set<AbortController>) => {
    for (const request of [...requests]) request.abort();
    requests.clear();
  };

  const end = () => {
    const run = active;
    if (!run) return;
    active = undefined;
    run.unfollow?.();
    run.current?.stop();
    run.current = undefined;
    letGo(run.refetches);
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
   * `refetch(todo)`: asks the network for the current argument again. The request belongs to
   * what asked: made while something subscribes, the last subscriber leaving lets go of it;
   * made while nothing does, `dispose()` does. Let go of, the promise rejects with an `AbortError`.
   */
  const refetch = (requestPolicy: NonNullable<RefetchOptions['requestPolicy']>): Promise<void> => {
    if (disposed || mocked) return Promise.resolve();
    // The variables now: a value they read that is not a signal (a module object) may have changed.
    const asked = untracked(() => variablesOf(currentArg()));
    if ('thrown' in asked) return Promise.resolve();
    if (active) {
      untracked(apply);
      if (active.current?.key !== asked.key) untracked(() => switchTo(asked));
    }
    const request: { key: number; variables: Record<string, unknown>; param: unknown } = active?.current ?? asked;
    const { key, variables, param } = request;
    // Nothing is sent for this argument: there is nothing to refresh.
    if (skippedBy(artifact, variables)) return Promise.resolve();
    const owner = active ? active.refetches : refetches;
    const controller = new AbortController();
    owner.add(controller);
    return abortableResult(client.query(query, variables, { ...base, requestPolicy }), controller.signal)
      .finally(() => owner.delete(controller))
      .then((answer) => {
        // Ended without an answer: another reader tore the request down.
        if (!answer) return;
        const result = carried(client, answer);
        optimism.answered(client, key, result);
        sync();
        if (!result.error) return;
        const failure = queryError(artifact, query, result.error);
        // What the refresh learned shows whether or not anything subscribes: a subscriber's
        // request got the same answer. With none, as for one: data with errors shows with
        // them (`partial`), else the data stays, and the error shows (until an answer without
        // errors: the cache is not read after a failure, see `readCache`).
        if (!active && !disposed && !mocked && state.key === key) {
          if (partial && result.data != null) {
            const sent = state.variables ?? sentVariables(variables);
            publish({ data: show(key, result.data, param, sent), loading: false, error: failure, key, variables: sent, stale: false, errors: errorEntries(query, result.error), param });
          } else publish({ ...state, loading: false, error: failure });
        }
        throw failure;
      });
  };

  // A preload that settles while nobody observes: the signals read the cache again.
  const stopPreloads = onPreload((from) => {
    if (from === client) sync();
  });
  // Anything else that fills the cache (api.fetch(), a component): what nobody observes reads it again when read.
  const stopAnswers = onNetworkAnswer((from) => {
    if (from === client && !active && !disposed) cache.value = cache.peek() + 1;
  });

  const result: Live<unknown> = {
    data,
    loading,
    error,
    dispose() {
      if (disposed) return;
      end();
      letGo(refetches);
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

/** `[arg, options]` of a call that takes the definition's argument only when it has one. */
function split(definition: CompiledDefinition, rest: readonly unknown[]): [arg: unknown, options: LiveOptions | undefined] {
  return (definition.arity ? [rest[0], rest[1]] : [undefined, rest[0]]) as [unknown, LiveOptions | undefined];
}

/**
 * `connect(client)` with signals: the core api of the client, which also has `live`. The
 * same client gives the same object, shared with components and the core `connect`;
 * `connect({ url })` makes the client, as the core one does.
 */
export function connect(client: Client | ConnectOptions): SignalsApi {
  const api = connectCore(client) as Api & { live?: SignalsApi['live'] };
  // Given options, the core made the client: the live queries run on that one.
  const made = api.client;
  api.live ??= (definition, ...rest) => {
    if (!isDefinition(definition)) {
      throw new Error(
        'nogql: live() takes a definition, export const name = defineQuery((query, arg) => ...), and was given something else. ' +
          'Pass the definition by its name, and make sure the nogql compiler runs on the module that defines it.',
      );
    }
    const [arg, options] = split(definition, rest);
    return live(made, definition, arg, options);
  };
  return api as SignalsApi;
}

const NOT_A_TARGET =
  'takes what api.live() returned, or its data, and this is something else. Pass the live query itself: refetch(todo).';

/** `refetch(live)` for a runtime without a view library: asks the network for the live query's current argument again. */
export function refetch(target: unknown, options?: RefetchOptions): Promise<void> {
  const found = targetOf(target);
  if (!found) throw new Error(`nogql: refetch() ${NOT_A_TARGET}`);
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
