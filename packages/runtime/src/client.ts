/**
 * Queries outside components, on any urql client: what `defineQuery()` compiles to,
 * and what `connect(client)` returns. Nothing here imports a view library, so a Worker,
 * a script or a test can run definitions, ad-hoc queries, mutations and subscriptions.
 * The view bindings run definitions through `startQuery(definition, arg)` and share
 * what is kept per client here (the mutation executor, the record of preloads).
 */
import { createRequest, type Client, type CombinedError, type OperationContext, type OperationResult } from '@urql/core';
import { guardData, sentVariables } from './guard.ts';
import { notCompiled, toDocument, withTypenames, type MutationOptions, type OperationArtifact } from './index.ts';
import * as optimism from './optimistic.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * What `defineQuery((query, arg) => ...)` compiles to: plain data, read by every way of
 * running the definition, so all of them send the same document.
 */
export interface CompiledDefinition {
  readonly artifact: OperationArtifact;
  /** How many arguments the definition takes after the query root: 0 or 1. */
  readonly arity: 0 | 1;
  /** The variables for an argument, and the argument with its default applied. */
  readonly variables: (arg: unknown) => readonly [Record<string, unknown>, unknown];
  /** The definition's callback, compiled: what it returns read from the response data. */
  readonly read: (query: unknown, arg: unknown) => unknown;
}

/** Whether a value is a compiled definition. */
export function isDefinition(value: unknown): value is CompiledDefinition {
  return (
    typeof value === 'object' && value !== null && typeof (value as CompiledDefinition).read === 'function' &&
    typeof (value as CompiledDefinition).variables === 'function' && typeof (value as CompiledDefinition).artifact === 'object'
  );
}

function definition(value: unknown, entry: string): CompiledDefinition {
  if (isDefinition(value)) return value;
  throw new Error(
    `nogql: ${entry}() takes a definition, export const name = defineQuery((query, arg) => ...), and was given something else. ` +
      'Pass the definition by its name, and make sure the nogql compiler runs on the module that defines it.',
  );
}

/** The runtime behind the generated `defineQuery`: source code never reaches it once compiled. */
export function defineQuery(): never {
  return notCompiled('defineQuery');
}

/** The options of `api.fetch()` and `api.query()`. */
export interface FetchOptions {
  /** `network-only` (the default: a long-lived process must not serve a stale cache), `cache-first` or `cache-and-network`. */
  requestPolicy?: 'cache-first' | 'cache-and-network' | 'network-only';
  context?: Partial<OperationContext>;
}

/** What `api.watch()` hands its listener. */
export interface WatchState<T> {
  /** The latest data; while another argument loads, the data of the previous one. */
  readonly data: T | undefined;
  /** Whether a request for the current argument is on its way. */
  readonly loading: boolean;
  /** Why the latest request failed, if it did. */
  readonly error: CombinedError | undefined;
}

/** What `api.watch()` returns: stops it. `update(arg)` watches another argument, keeping the data until it is in. */
export interface Watching<A = unknown> {
  (): void;
  update(arg: A): void;
}

type Mutate = (artifact?: OperationArtifact, field?: string, variables?: Record<string, unknown>, options?: MutationOptions<unknown>) => Promise<unknown>;
type Subscribe = (artifact?: OperationArtifact, field?: string, variables?: Record<string, unknown>, options?: StreamOptions) => AsyncIterable<unknown>;

/** The options of a subscription through `connect(client).subscription`. */
export interface StreamOptions {
  context?: Partial<OperationContext>;
}

/** What `connect(client)` returns, as the runtime sees it (the generated module types it per schema). */
export interface Api {
  readonly client: Client;
  preload(definition: unknown, arg?: unknown): Promise<void>;
  fetch(definition: unknown, ...rest: unknown[]): Promise<unknown>;
  query(artifact: unknown, variables?: unknown, read?: unknown, options?: FetchOptions): Promise<unknown>;
  watch(definition: unknown, ...rest: unknown[]): Watching;
  readonly mutation: Mutate;
  readonly subscription: Subscribe;
}

const NO_VARIABLES: Record<string, unknown> = Object.freeze({}) as Record<string, unknown>;

/** Properties tools probe functions for; they are not uncompiled field calls. */
const PROBES = new Set(['then', 'toJSON', 'asymmetricMatch', 'nodeType']);

/**
 * Executors are plain functions after compilation. Uncompiled code calls fields on
 * them instead (`mutation.addTodo(...)`), which would fail with an unhelpful
 * "not a function"; this explains what went wrong.
 */
export function guardUncompiled<T extends object>(executor: T, entry: string): T {
  return new Proxy(executor, {
    get(target, property, receiver) {
      if (typeof property === 'string' && !(property in target) && !PROBES.has(property)) notCompiled(entry);
      return Reflect.get(target, property, receiver);
    },
  });
}

/** Whether a view library is rendering right now; the view bindings register theirs. */
const renderChecks = new Set<() => boolean>();

/** Registers how a view library tells it is rendering, for the development checks of `preload` and `refetch`. */
export function addRenderCheck(check: () => boolean): void {
  renderChecks.add(check);
}

/** Throws in development when called while a component renders: rendering again must not start a request. */
export function notWhileRendering(call: string, instead: string): void {
  if (process.env.NODE_ENV === 'production') return;
  for (const check of renderChecks) {
    if (check()) throw new Error(`nogql: ${call} was called while rendering. Call it from an event handler or an effect, ${instead}; rendering again must not start a request.`);
  }
}

/** How long a preload stands in for the first request of a render with a network policy. */
const PRELOAD_WINDOW = 30_000;

/** Keys preloaded on each client, with when their result came in. */
const preloads = new WeakMap<Client, Map<number, number>>();

/**
 * Whether a preload of this key brought a result less than 30 seconds ago that no render
 * used yet: a render with `network-only` or `cache-and-network` then reads it from the
 * cache instead of requesting it again.
 */
export function preloaded(client: Client, key: number): boolean {
  const at = preloads.get(client)?.get(key);
  return at !== undefined && Date.now() - at < PRELOAD_WINDOW;
}

/** A render that used a preload committed: the next one requests as its policy says. */
export function consumePreload(client: Client, key: number): void {
  preloads.get(client)?.delete(key);
}

const mutators = new WeakMap<Client, Mutate>();

/**
 * The mutation executor of a client: compiled `mutation.field(args, options)` calls it as
 * `mutation(artifact, "field", variables, options)`. One per client, shared by
 * `startMutation()` and `connect(client).mutation`, so optimistic values reach every
 * component mounted on the client.
 */
export function mutationExecutor(client: Client): Mutate {
  let executor = mutators.get(client);
  if (executor) return executor;
  const mutate: Mutate = (artifact, field, variables = NO_VARIABLES, options) => {
    if (!artifact || field === undefined) notCompiled('startMutation');
    const literal = options?.optimistic;
    if (literal !== undefined && !artifact.optimistic && process.env.NODE_ENV !== 'production') {
      throw new Error(
        `nogql: ${artifact.name} was called with an optimistic value the compiler did not see. Write it as an object ` +
          'literal in the call itself, e.g. mutation.toggleTodo({ id }, { optimistic: { id, done: true } }), so the ' +
          'compiler can select its fields and tell the runtime how to find its objects.',
      );
    }
    // Without the artifact's typenames: urql's document cache refetches the queries of
    // every type in `additionalTypenames` on any result, a failed one included. The
    // types in the result's data are enough, and a failure changed nothing.
    const source = client.mutation(toDocument(artifact), variables, options?.context);
    // The guard compares later reads with what is sent now, not with what the variables hold then.
    const sent = sentVariables(variables);
    const unwrap = (result: OperationResult) => {
      if (result.error) throw result.error;
      return guardData(result.data as Record<string, unknown>, artifact, sent)[field];
    };
    if (literal === undefined || !artifact.optimistic) return source.toPromise().then(unwrap);
    const pending = optimism.start(client, artifact, artifact.optimistic, literal);
    return new Promise((resolve, reject) => {
      // Settled where the result leaves the exchanges, before any refetch it causes is sent.
      source.subscribe((result) => {
        if (result.hasNext) return;
        if (result.error) pending.fail();
        else pending.confirm((result.data as Record<string, unknown> | null | undefined)?.[field] ?? null);
        try {
          resolve(unwrap(result));
        } catch (error) {
          reject(error);
        }
      });
    });
  };
  executor = guardUncompiled(mutate, 'startMutation');
  mutators.set(client, executor);
  return executor;
}

/**
 * A subscription as an async iterable: each event of the root field, in order. Breaking
 * out of the loop (or `return()`) unsubscribes; an error rejects the pending `next()`.
 */
function subscriptionStream(client: Client): Subscribe {
  const subscribe: Subscribe = (artifact, field, variables = NO_VARIABLES, options) => {
    if (!artifact || field === undefined) notCompiled('connect(client).subscription');
    const sent = sentVariables(variables);
    return {
      [Symbol.asyncIterator](): AsyncIterator<unknown> {
        const queue: OperationResult[] = [];
        let waiting: { resolve: (result: IteratorResult<unknown>) => void; reject: (error: unknown) => void } | undefined;
        let done = false;
        let failure: CombinedError | undefined;
        let subscription: { unsubscribe(): void } | undefined;
        const finish = () => {
          done = true;
          subscription?.unsubscribe();
        };
        const deliver = (result: OperationResult) => {
          if (result.error) {
            failure = result.error;
            finish();
          }
          if (!waiting) {
            if (!result.error && result.data != null) queue.push(result);
            return;
          }
          const { resolve, reject } = waiting;
          waiting = undefined;
          if (result.error) reject(result.error);
          else if (result.data != null) resolve({ done: false, value: event(result) });
          else queue.length = 0;
        };
        const event = (result: OperationResult) => guardData(result.data as Record<string, unknown>, artifact, sent)[field];
        const request = createRequest(toDocument(artifact), variables);
        subscription = client.executeSubscription(request, options?.context).subscribe((result) => {
          if (!done) deliver(result);
        });
        // An error delivered at once ended the stream before it could be let go.
        if (done) subscription.unsubscribe();
        return {
          next() {
            const next = queue.shift();
            if (next) return Promise.resolve({ done: false, value: event(next) });
            if (failure) {
              const error = failure;
              failure = undefined;
              return Promise.reject(error);
            }
            if (done) return Promise.resolve({ done: true, value: undefined });
            return new Promise((resolve, reject) => (waiting = { resolve, reject }));
          },
          return() {
            finish();
            waiting?.resolve({ done: true, value: undefined });
            waiting = undefined;
            queue.length = 0;
            return Promise.resolve({ done: true, value: undefined });
          },
        };
      },
    };
  };
  return guardUncompiled(subscribe, 'connect(client).subscription');
}

/** `[arg, rest...]` of a call that takes the definition's argument only when it has one. */
function split(definition: CompiledDefinition, rest: readonly unknown[]): [arg: unknown, after: unknown] {
  return definition.arity ? [rest[0], rest[1]] : [undefined, rest[0]];
}

const apis = new WeakMap<Client, Api>();

/**
 * Binds definitions, ad-hoc queries, mutations and subscriptions to a urql client. The
 * same client gives the same object, so components using that client share its cache,
 * its optimistic values and its preloads.
 */
export function connect(client: Client): Api {
  let api = apis.get(client);
  if (api) return api;

  const run = async (artifact: OperationArtifact, variables: Record<string, unknown>, options: FetchOptions | undefined) => {
    const context = withTypenames(artifact, { ...options?.context, requestPolicy: options?.requestPolicy ?? 'network-only' });
    const sent = sentVariables(variables);
    const result = await client.query(toDocument(artifact), variables, context).toPromise();
    if (result.error) throw result.error;
    return guardData(result.data, artifact, sent);
  };

  api = {
    client,

    preload(value, arg) {
      notWhileRendering('preload()', 'or in a route loader: api.preload(definition, arg)');
      const compiled = definition(value, 'preload');
      const [variables] = compiled.variables(compiled.arity ? arg : undefined);
      const query = toDocument(compiled.artifact);
      const context = withTypenames(compiled.artifact, undefined);
      const cached = client.readQuery(query, variables, { ...context, requestPolicy: 'cache-only' });
      if (cached && cached.data != null && !cached.error) return Promise.resolve();
      const { key } = createRequest(query, variables);
      // A failed request is not kept: a render then asks again and throws to its boundary.
      return client
        .query(query, variables, context)
        .toPromise()
        .then(
          (result) => {
            if (result.data == null) return;
            let byKey = preloads.get(client);
            if (!byKey) preloads.set(client, (byKey = new Map()));
            byKey.set(key, Date.now());
          },
          () => {},
        );
    },

    async fetch(value, ...rest) {
      const compiled = definition(value, 'fetch');
      const [arg, options] = split(compiled, rest);
      const [variables, param] = compiled.variables(arg);
      return compiled.read(await run(compiled.artifact, variables, options as FetchOptions | undefined), param);
    },

    async query(artifact, variables, read, options) {
      if (typeof artifact === 'function' || typeof variables !== 'function' || typeof read !== 'function') notCompiled('connect(client).query');
      const [values] = (variables as CompiledDefinition['variables'])(undefined);
      return (read as (query: unknown) => unknown)(await run(artifact as OperationArtifact, values, options));
    },

    watch(value, ...rest) {
      const compiled = definition(value, 'watch');
      const [first, listener] = split(compiled, rest);
      if (typeof listener !== 'function') throw new Error('nogql: watch() takes a listener function after the definition and its argument.');
      const { artifact } = compiled;
      const query = toDocument(artifact);
      const context = withTypenames(artifact, undefined);
      let state: WatchState<unknown> = { data: undefined, loading: true, error: undefined };
      let stopped = false;
      let current: { key: number; param: unknown; variables: Record<string, unknown>; raw: unknown; shown: unknown; stop: () => void } | undefined;

      const emit = (next: WatchState<unknown>) => {
        state = next;
        (listener as (state: WatchState<unknown>) => void)(state);
      };
      /** What the listener gets of the raw data: optimistic values applied, read by the definition. */
      const show = (watched: NonNullable<typeof current>) => {
        const patched = optimism.patch(client, watched.key, watched.raw, artifact.nullable);
        watched.shown = patched;
        return compiled.read(guardData(patched, artifact, watched.variables), watched.param);
      };

      const start = (arg: unknown) => {
        current?.stop();
        const [variables, param] = compiled.variables(arg);
        const { key } = createRequest(query, variables);
        const watched = { key, param, variables: sentVariables(variables), raw: undefined as unknown, shown: undefined as unknown, stop: () => {} };
        current = watched;
        let loading = true;
        const unwatch = optimism.watch(client, {
          shown: () => (watched.raw !== undefined ? [[key, watched.raw] as const] : []),
          loading: () => loading,
          changed: () => {
            if (current !== watched || watched.raw === undefined) return;
            if (optimism.patch(client, key, watched.raw, artifact.nullable) !== watched.shown) emit({ ...state, data: show(watched) });
          },
          reexecute: () => {
            void client.query(query, variables, { ...context, requestPolicy: 'network-only' }).toPromise()
              .then((result) => optimism.answered(client, key, result));
            return true;
          },
        });
        if (state.loading === false || state.error) emit({ data: state.data, loading: true, error: undefined });
        const subscription = client.query(query, variables, context).subscribe((result) => {
          if (stopped || current !== watched) return;
          optimism.received(client, key, result);
          loading = !!(result.stale || (result as { fetching?: boolean }).fetching);
          if (result.data != null && !(result.error && watched.raw !== undefined)) watched.raw = result.data;
          const data = watched.raw !== undefined ? show(watched) : state.data;
          emit({ data, loading, error: result.error });
        });
        watched.stop = () => {
          subscription.unsubscribe();
          unwatch();
        };
      };

      const stop = (() => {
        stopped = true;
        current?.stop();
        current = undefined;
      }) as Watching;
      stop.update = (arg) => {
        if (!stopped) start(arg);
      };
      emit(state);
      start(first);
      return stop;
    },

    mutation: mutationExecutor(client),
    subscription: subscriptionStream(client),
  };
  apis.set(client, api);
  return api;
}
