/**
 * Queries outside components, on any urql client: what `defineQuery()` compiles to,
 * and what `connect(client)` returns. Nothing here imports a view library, so a Worker,
 * a script or a test can run definitions, ad-hoc queries, mutations and subscriptions.
 * The view bindings run definitions through `startQuery(definition, arg)` and share
 * what is kept per client here (the mutation executor, the record of preloads).
 */
import { type Client, type CombinedError, createRequest, type OperationContext, type OperationResult } from '@urql/core';
import type { AcceptOptions } from './accept.ts';
import { guardData, sentVariables } from './guard.ts';
import { type ConnectOptions, createClient, isClient, isSharedClient, refuseInSharedCache, streams, trackDefinition } from './hydration.ts';
import { pageError } from './parts.ts';
import { followParts, place } from './parts-slot.ts';
import { type MutationOptions, notCompiled, type OperationArtifact, type SubscriptionOptions, toDocument, withTypenames } from './index.ts';
import { now } from './clock.ts';
import { callDirectives, changeDirectives, contextOf, type DirectiveValues, directiveValuesOf, onDirectivesChange, sameDirectives, sentWith, setDirectiveValues, valuesSentBy, withDirectives } from './directives.ts';
import { answeredSince, lastWrite } from './ledger.ts';
import * as optimism from './views.ts';
import { features, notInstalled } from './features.ts';
import type { Calls } from './calls.ts';
import { answerOnItsWay, answerOrAsk, because, becauseUnless, tagOf, tagRequests } from './reasons.ts';
import { abortReason, answerOf, cachePartial, firstPartResult, firstResult, networkAnswer, signalOf, untilAborted } from './client/first-answer.ts';
import { consumePreload, notWhileRendering, recordPreload, rememberPreload } from './client/preloads.ts';
import { carried, completes, eventOf, missedElsewhere, networkErrors, observe, readCache, requestPolicyOf } from './client/answers.ts';

export { untilAborted, cachePartial, answerOf, emptyFailure, finalAnswer, othersCacheHit, networkAnswer, completeResult, firstPart, firstResult, abortableResult } from './client/first-answer.ts';
export { addRenderCheck, notWhileRendering, preloaded, consumePreload, warnPreloadMismatch, onPreload } from './client/preloads.ts';
export { registerSession, replacedInSession, checkSessionClient } from './client/sessions.ts';
export { type Target, registerTarget, targetOf, sameShape, fromNetwork, cachelessFrom, onNetworkAnswer, onAnswer, failureOf, eventOf, carried, failedWith, readCache, missedElsewhere, requestPolicyOf, completes } from './client/answers.ts';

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

/**
 * What `definePages((query, after = null, arg) => ..., next)` compiles to: the operation of
 * one page, its variables for a page parameter and an argument, the page function and the
 * second function, read by every way of reading the feed (`startPages(definition, arg)`,
 * `api.preload`, `api.pages`, `api.live`).
 */
export interface CompiledFeedDefinition {
  readonly artifact: OperationArtifact;
  /** How many arguments the definition takes after the page parameter: 0 or 1. */
  readonly arity: 0 | 1;
  /** A page's variables for its parameter (`undefined`: the first page) and the argument, and the parameter with its default applied. */
  readonly variables: (param: unknown, arg: unknown) => readonly [Record<string, unknown>, unknown];
  /** The page function, compiled: what one page is, read from the response data. */
  readonly read: (query: unknown, param: unknown, arg: unknown) => unknown;
  /** The parameter of the page after a page; `null` or `undefined` when there is none. Absent for a `{ previous }` feed. */
  readonly next?: ((page: unknown, param: unknown) => unknown) | undefined;
  /**
   * `definePages(page, { previous })`: the parameter of the page before a page, for a feed read
   * toward the start of its list. Its pages are handed out in list order (see `PreviousPages`).
   */
  readonly previous?: ((page: unknown, param: unknown) => unknown) | undefined;
  readonly pages: true;
}

/** Whether a value is a compiled feed definition (`definePages()`). */
export function isFeedDefinition(value: unknown): value is CompiledFeedDefinition {
  const feed = value as unknown as CompiledFeedDefinition;
  return isDefinition(value) && feed.pages === true && (typeof feed.next === 'function' || typeof feed.previous === 'function');
}

/** A feed definition's chain function (`next`, or `previous`) and whether it reads toward the list's start. */
export function chainOfDefinition(compiled: CompiledFeedDefinition): { next: (page: unknown, param: unknown) => unknown; backward: boolean } {
  return compiled.previous ? { next: compiled.previous, backward: true } : { next: compiled.next!, backward: false };
}

/** The variables of a definition's first request for an argument, as the client sends them: a feed definition's first page. */
export function firstVariables(client: Client, compiled: CompiledDefinition | CompiledFeedDefinition, arg: unknown, override?: DirectiveValues): readonly [Record<string, unknown>, unknown] {
  return isFeedDefinition(compiled) ? pageVariables(client, compiled, undefined, arg, override) : definitionVariables(client, compiled as CompiledDefinition, arg, override);
}

/**
 * A definition's variables for an argument as the client sends them: the definition's, and the
 * client's values of the config's operation directives (see directives.ts), each argument the call's
 * `directives` option gives in their place. With the argument applied its default, as `variables` gives it.
 */
export function definitionVariables(client: Client, compiled: CompiledDefinition, arg: unknown, override?: DirectiveValues): readonly [Record<string, unknown>, unknown] {
  const [variables, param] = compiled.variables(arg);
  return [sentWith(client, compiled.artifact, variables, override), param];
}

/** A feed definition's variables of a page (its parameter, the argument) as the client sends them. */
export function pageVariables(client: Client, compiled: CompiledFeedDefinition, param: unknown, arg: unknown, override?: DirectiveValues): readonly [Record<string, unknown>, unknown] {
  const [variables, resolved] = compiled.variables(param, arg);
  return [sentWith(client, compiled.artifact, variables, override), resolved];
}

/** A feed definition's variables of a page with the values its feed was started with (`valuesSentBy`). */
export function pageWith(compiled: CompiledFeedDefinition, param: unknown, arg: unknown, values: DirectiveValues | undefined): readonly [Record<string, unknown>, unknown] {
  const [variables, resolved] = compiled.variables(param, arg);
  return [withDirectives(variables, compiled.artifact, values), resolved];
}

/**
 * Whether a query sends nothing for these variables: every root field is selected under
 * conditions, and none of them holds.
 */
export function skippedBy(artifact: OperationArtifact, variables: Readonly<Record<string, unknown>>): boolean {
  return !!artifact.skip && !artifact.skip.unless.some((all) => all.every((name) => variables[name] === true));
}

/** The root a skipped operation hands out: nothing selected. */
export function emptyRoot(artifact: OperationArtifact): Record<string, unknown> {
  return Object.freeze({ __typename: artifact.skip!.root }) as Record<string, unknown>;
}

/** Whether a value is a compiled definition. */
export function isDefinition(value: unknown): value is CompiledDefinition {
  return (
    typeof value === 'object' && value !== null && typeof (value as CompiledDefinition).read === 'function' &&
    typeof (value as CompiledDefinition).variables === 'function' && typeof (value as CompiledDefinition).artifact === 'object'
  );
}

function definition(value: unknown, entry: string): CompiledDefinition {
  if (isFeedDefinition(value)) throw feedMisuse(entry);
  if (isDefinition(value)) return value;
  throw new Error(
    `tactiql: ${entry}() takes a definition, export const name = defineQuery((query, arg) => ...), and was given something else. ` +
      'Pass the definition by its name, and make sure the tactiql compiler runs on the module that defines it.',
  );
}

/** What running a feed definition for one result throws (the compiler reports it first: TACTIQL1150). */
export function feedMisuse(entry: string): Error {
  return new Error(
    `tactiql: ${entry}() runs a definition for one result, and was given a feed definition (definePages()), which is read page by page: ` +
      'startPages(definition, arg) in a component, api.pages(definition, arg) in a loop, api.preload(definition, arg) for its first page.',
  );
}

/** A feed definition, or the error that says what the call takes. */
function feedDefinition(value: unknown, entry: string): CompiledFeedDefinition {
  if (isFeedDefinition(value)) return value;
  throw new Error(
    `tactiql: ${entry}() takes a feed definition, export const name = definePages((query, after = null, arg) => ..., next), and was given ` +
      `${isDefinition(value) ? 'a definition of one result (defineQuery()): run it with api.fetch(definition, arg)' : 'something else'}. ` +
      'Pass the definition by its name, and make sure the tactiql compiler runs on the module that defines it.',
  );
}

/** The runtime behind the generated `defineQuery`: source code never reaches it once compiled. */
export function defineQuery(): never {
  return notCompiled('defineQuery');
}

/** The runtime behind the generated `definePages`: source code never reaches it once compiled. */
export function definePages(): never {
  return notCompiled('definePages');
}

/** The options of `api.fetch()` and `api.query()`. */
export interface FetchOptions extends PreloadOptions {
  /** `network-only` (the default: a long-lived process must not serve a stale cache), `cache-first` or `cache-and-network`. */
  requestPolicy?: 'cache-first' | 'cache-and-network' | 'network-only';
  context?: Partial<OperationContext>;
}

/** The options of `api.preload()`. */
export interface PreloadOptions {
  /**
   * Cancels the call: when it aborts, the promise rejects with its reason (an `AbortError`)
   * at once, and the request is let go (urql tears it down when nothing else reads it,
   * which aborts the fetch). Already aborted, nothing is sent.
   */
  signal?: AbortSignal;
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

export type Mutate = (artifact?: OperationArtifact, field?: string, variables?: Record<string, unknown>, options?: MutationOptions<unknown, string, unknown>) => Promise<unknown>;
export type Subscribe = (artifact?: OperationArtifact, field?: string, variables?: Record<string, unknown>, options?: StreamOptions) => AsyncIterable<unknown>;

/** The options of a subscription through `connect(client).subscription`. */
export interface StreamOptions<Typename extends string = string> {
  context?: Partial<OperationContext>;
  /** The object types whose queries refetch on each event; by default, events only patch what is on screen. */
  refetch?: readonly Typename[];
  /** Each event's object goes into this list, as a component's subscription puts it (see `SubscriptionOptions.insert`): nothing is asked. */
  insert?: SubscriptionOptions<Typename>['insert'];
  /** Each event takes an object out of the lists, as a component's subscription does (see `SubscriptionOptions.remove`). */
  remove?: SubscriptionOptions<Typename>['remove'];
}

/** What `connect(client)` returns, as the runtime sees it (the generated module types it per schema). */
export interface Api {
  readonly client: Client;
  preload(definition: unknown, ...rest: unknown[]): Promise<void>;
  fetch(definition: unknown, ...rest: unknown[]): Promise<unknown>;
  query(artifact: unknown, variables?: unknown, read?: unknown, options?: FetchOptions): Promise<unknown>;
  /** The pages of a feed definition, one request each, for `for await`. */
  pages(definition: unknown, ...rest: unknown[]): AsyncIterable<unknown>;
  watch(definition: unknown, ...rest: unknown[]): Watching;
  /**
   * The values of the config's operation directives the client sends from now on, in place of
   * all it had (`connect({ directives })`): every query, feed, live query and watch that shows
   * a result asks again with them (`directives` in the request log), `keepPrevious` kept.
   */
  setDirectives(values: DirectiveValues): void;
  /** Applies a mutation result this client did not send (a server action returned it) to what is on screen. */
  accept(result: unknown, options?: AcceptOptions): void;
  readonly mutation: Mutate;
  readonly subscription: Subscribe;
}

export const NO_VARIABLES: Record<string, unknown> = Object.freeze({}) as Record<string, unknown>;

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

/**
 * A subscription as an async iterable: each event of the root field, in order. Every
 * `next()` settles, in the order it was called: with an event, with `done` once the
 * stream ended or was closed, or, for one read only, with the error that ended it.
 * Breaking out of the loop (or `return()`) unsubscribes.
 */
function subscriptionStream(client: Client): Subscribe {
  const subscribe: Subscribe = (artifact, field, variables = NO_VARIABLES, options) => {
    if (!artifact || field === undefined) notCompiled('connect(client).subscription');
    variables = sentWith(client, artifact, variables, callDirectives(options));
    const sent = sentVariables(variables);
    return {
      [Symbol.asyncIterator](): AsyncIterator<unknown> {
        const event = (result: OperationResult) => guardData(result.data as Record<string, unknown>, artifact, sent)[field];
        const DONE: IteratorResult<unknown> = { done: true, value: undefined };
        /** Events nobody asked for yet. */
        const queue: unknown[] = [];
        /** Reads waiting for an event, oldest first. */
        const waiting: { resolve: (result: IteratorResult<unknown>) => void; reject: (error: unknown) => void }[] = [];
        let done = false;
        /** The error that ended the stream, until one read has it. */
        let failure: { error: CombinedError } | undefined;
        let subscription: { unsubscribe(): void } | undefined;
        /** No more events: the reads still waiting are done, after any that gets the error. */
        const finish = (error?: CombinedError) => {
          if (done) return;
          done = true;
          subscription?.unsubscribe();
          const first = waiting.shift();
          if (error) {
            if (first) first.reject(error);
            else failure = { error };
          } else first?.resolve(DONE);
          for (const read of waiting.splice(0)) read.resolve(DONE);
        };
        const request = createRequest(toDocument(artifact), variables);
        // Its insert and remove: the events of this loop go into one overlay per list.
        const lists: optimism.EventLists = { insert: options?.insert, remove: options?.remove, overlays: new Map() };
        let previous: OperationResult | undefined;
        subscription = observe<OperationResult>(
          because({ reason: 'call', cause: { name: field } }, () => client.executeSubscription(request, options?.context)),
          (result) => {
            if (done) return;
            if (completes(result, previous)) return;
            const answer = eventOf(result, previous);
            previous = result;
            if (answer.error) return finish(answer.error);
            // Its objects patch what is on screen, as a mutation's result does.
            because({ reason: 'subscription', cause: { name: field }, after: tagOf(result.operation)?.id }, () => optimism.event(client, artifact, result.data, options?.refetch, lists, contextOf(result.operation.query, result.operation.variables)));
            const value = event(result);
            const read = waiting.shift();
            if (read) read.resolve({ done: false, value });
            else queue.push(value);
          },
          () => finish(),
        );
        // The stream ended at once (an error delivered synchronously) before it could be let go.
        if (done) subscription.unsubscribe();
        return {
          next() {
            if (queue.length) return Promise.resolve({ done: false, value: queue.shift() });
            if (failure) {
              const { error } = failure;
              failure = undefined;
              return Promise.reject(error);
            }
            if (done) return Promise.resolve(DONE);
            return new Promise((resolve, reject) => void waiting.push({ resolve, reject }));
          },
          return() {
            finish();
            queue.length = 0;
            failure = undefined;
            return Promise.resolve(DONE);
          },
        };
      },
    };
  };
  return guardUncompiled(subscribe, 'connect(client).subscription');
}

/**
 * The calls of mutations and subscriptions (calls.ts): loaded with the store, by `installMutations()`,
 * which compiled code calls in each module with a mutation or a subscription.
 */
export function callsFor(call: string): Calls {
  if (!features.calls) throw notInstalled(call, '@tactiql/runtime/mutations', 'installMutations()');
  return features.calls;
}

/**
 * The mutation executor of a client (calls.ts): compiled `mutation.field(args, options)` calls it
 * as `mutation(artifact, "field", variables, options)`. One per client, shared by `startMutation()`
 * and `connect(client).mutation`.
 */
export const mutationExecutor = (client: Client, call = 'a mutation'): Mutate => callsFor(call).mutationExecutor(client);

/** `[arg, rest...]` of a call that takes the definition's argument only when it has one. */
function split(definition: CompiledDefinition | CompiledFeedDefinition, rest: readonly unknown[]): [arg: unknown, after: unknown] {
  return definition.arity ? [rest[0], rest[1]] : [undefined, rest[0]];
}

/** What `connect()` runs a definition's operation with (`api.fetch()`, each page of `api.pages()`). */
type Run = (artifact: OperationArtifact, variables: Record<string, unknown>, options: FetchOptions | undefined, reason?: 'call' | 'page') => Promise<unknown>;

/**
 * The api's calls outside a render: `api.preload()`, `api.pages()`, `api.watch()` and
 * `api.setDirectives()`. Loaded by `installApiCalls()` of `@tactiql/runtime/api-calls`, which
 * compiled code calls in each module that reads one of them off an api; an app that calls none
 * does not ship them. Found at the call: an api made before the module that calls one loads
 * calls it once it is in.
 */
export interface ApiCalls {
  preload: typeof preload;
  pages: typeof pages;
  watch: typeof watch;
  setDirectives: typeof setDirectives;
}

export const apiCalls: ApiCalls = { preload, pages, watch, setDirectives };

function apiCallsFor(call: string): ApiCalls {
  if (!features.api) throw notInstalled(call, '@tactiql/runtime/api-calls', 'installApiCalls()');
  return features.api;
}

function preload(client: Client, value: unknown, rest: readonly unknown[]): Promise<void> {
  notWhileRendering('preload()', 'or in a route loader: api.preload(definition, arg)');
  const compiled = isFeedDefinition(value) ? value : definition(value, 'preload');
  refuseInSharedCache(client, compiled.artifact.name);
  const [arg, options] = split(compiled, rest) as [unknown, PreloadOptions | undefined];
  const signal = options?.signal;
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  let variables: Record<string, unknown>;
  try {
    [variables] = firstVariables(client, compiled, compiled.arity ? arg : undefined, callDirectives(options));
  } catch {
    // The definition's default threw: there is nothing to send. The render that runs
    // it throws the same error to its boundary; a route loader must not throw instead.
    return Promise.resolve();
  }
  // Nothing would be sent for this argument: there is nothing to preload.
  if (skippedBy(compiled.artifact, variables)) return Promise.resolve();
  const query = toDocument(compiled.artifact);
  const context = withTypenames(compiled.artifact, undefined);
  const { key } = createRequest(query, variables);
  rememberPreload(client, compiled.artifact, key, variables);
  // After a failure the cache is not read (see `readCache`): it may hold an older result.
  const failedBefore = !!networkErrors.get(client)?.has(key);
  const why = { reason: 'call', cause: { name: compiled.artifact.name }, detail: 'preload' } as const;
  // Its read of the cache is the call's too: the log says `(call: preload) [cache]` when it finds it.
  const cached = because(why, () => readCache(client, query, variables, context));
  // What a cache has of the query in part is not in the cache (see `cachePartial`), nor the first
  // payloads of a response in parts it kept (`hasNext`: a stream torn down midway, see parts.ts).
  if (cached && cached.data != null && !cached.error && !cachePartial(cached) && !cached.hasNext) {
    // Found: the next render reads it, even one whose policy asks the network.
    recordPreload(client, key, now());
    trackDefinition(client, key);
    return Promise.resolve();
  }
  // Not in the cache, or kept there with an error: ask the network, whatever the
  // client's default policy is (a preload exists to fetch; `cache-only` would not).
  // On a server that streams, an operation with parts is in with its first part (see `firstPartResult`).
  const inParts = !!compiled.artifact.parts?.length && streams(client);
  if (inParts) followParts(client);
  const request = (inParts ? firstPartResult : firstResult)(because(why, () => client.query(query, variables, { ...context, requestPolicy: 'network-only' })), signal, () => true)
    .then(
      // A result with any error is not kept as a preload: the render asks again, whatever
      // its policy, and follows the first-load rule (a failure throws to its boundary).
      // The cache may hold a failure with data, or an older one when this one had none;
      // when it holds nothing, the render asks as its policy says.
      (answer) => {
        const result = carried(client, answer);
        optimism.fetched(client, key, result);
        // Not read again now: a render subscribed to this request would get the read's answer (see `readCache`).
        const kept = result.data != null || cached?.data != null || failedBefore;
        if (!result.error) recordPreload(client, key, now());
        else if (kept) recordPreload(client, key, 'failed');
        else consumePreload(client, key);
      },
      (error: unknown) => {
        consumePreload(client, key);
        // Cancelled: the caller hears of it. Otherwise a preload never rejects.
        if (signal?.aborted) throw error;
      },
    );
  // `<Hydrate>` waits for what is on its way, cancelled or not; one cancelled brings it nothing.
  trackDefinition(client, key, request, true);
  return request;
}

function pages(client: Client, run: Run, value: unknown, rest: readonly unknown[]): AsyncIterable<unknown> {
  const compiled = feedDefinition(value, 'pages');
  const [arg, options] = split(compiled, rest) as [unknown, FetchOptions | undefined];
  const signal = signalOf(options);
  // One request per page, each when the loop asks for it: leaving the loop (break, return,
  // a throw) requests nothing more, and nothing stays subscribed (see `firstResult`).
  const iterate = async function* (): AsyncGenerator<unknown, void, undefined> {
    let param: unknown;
    // Every page in the values the loop started with: page two never in another country than page one.
    const values = valuesSentBy(client, compiled.artifact, callDirectives(options));
    for (let index = 0; ; index++) {
      const [variables, resolved] = pageWith(compiled, param, arg, values);
      // Page one is what a client's `startPages(definition, arg)` renders first: `<Hydrate>` sends it.
      const fetched = run(compiled.artifact, variables, options, index ? 'page' : 'call');
      if (index === 0 && !skippedBy(compiled.artifact, variables)) trackDefinition(client, createRequest(toDocument(compiled.artifact), variables).key, fetched);
      const page = compiled.read(await fetched, resolved, arg);
      yield page;
      if (signal?.aborted) throw abortReason(signal);
      // A `{ previous }` feed's loop goes on toward the list's start: each page earlier than the one before.
      const after = chainOfDefinition(compiled).next(page, resolved);
      if (after == null) return;
      param = after;
    }
  };
  return iterate();
}

function watch(client: Client, value: unknown, rest: readonly unknown[]): Watching {
  const compiled = definition(value, 'watch');
  const [first, listener] = split(compiled, rest);
  if (typeof listener !== 'function') throw new Error('tactiql: watch() takes a listener function after the definition and its argument.');
  const { artifact } = compiled;
  const query = toDocument(artifact);
  const context = withTypenames(artifact, undefined);
  const asked = requestPolicyOf(client, createRequest(query, {}), undefined);
  let state: WatchState<unknown> = { data: undefined, loading: true, error: undefined };
  let stopped = false;
  type Watched = { key: number; param: unknown; variables: Record<string, unknown>; raw: unknown; shown: unknown; kept: Watched | undefined; stop: () => void };
  let current: Watched | undefined;

  let emitted = false;
  const emit = (next: WatchState<unknown>) => {
    emitted = true;
    state = next;
    (listener as (state: WatchState<unknown>) => void)(state);
  };
  /** What the listener gets of the raw data: optimistic values applied, read by the definition. */
  const show = (watched: Watched) => {
    const patched = optimism.patch(client, watched.key, watched.raw, artifact.nullable);
    watched.shown = patched;
    return compiled.read(guardData(patched, artifact, watched.variables), watched.param);
  };

  const start = (arg: unknown) => {
    const previous = current;
    previous?.stop();
    const [variables, param] = definitionVariables(client, compiled, arg);
    const { key } = createRequest(query, variables);
    // The previous argument's data the listener keeps until this one's is in: the overlays patch it meanwhile.
    const kept = previous?.raw !== undefined ? previous : previous?.kept;
    const watched: Watched = { key, param, variables: sentVariables(variables), raw: undefined, shown: undefined, kept, stop: () => {} };
    current = watched;
    if (skippedBy(artifact, variables)) {
      // Nothing is sent for this argument: the definition reads the empty root.
      watched.stop = () => {};
      // The listener has this argument's empty data now, not the previous one's: the next argument keeps none of that.
      watched.kept = undefined;
      emit({ data: compiled.read(guardData(emptyRoot(artifact), artifact, watched.variables), param), loading: false, error: undefined });
      return;
    }
    // Loading: said first, when it starts, and again for each argument after one was in.
    if (!emitted || state.loading === false || state.error) {
      emit({ data: state.data, loading: true, error: undefined });
      // The listener stopped the watch, or watches another argument now: nothing to ask for.
      if (stopped || current !== watched) return;
    }
    let loading = true;
    const unwatch = optimism.watch(client, {
      typenames: artifact.typenames,
      // What a mutation's result must carry for the query not to be asked again (see refetch-rule.ts).
      places: artifact,
      shown: () => (watched.raw !== undefined ? [[key, watched.raw] as const] : watched.kept ? [[watched.kept.key, watched.kept.raw] as const] : []),
      loading: (shownKey) => shownKey === key && loading,
      // What the listener gets next, in place of kept data or of nothing: sent before a
      // mutation that settles meanwhile, it may answer with data from before it.
      replacing: () => (watched.raw === undefined ? [key] : []),
      changed: () => {
        const on = watched.raw !== undefined ? watched : watched.kept;
        if (current !== watched || !on) return;
        if (optimism.patch(client, on.key, on.raw, artifact.nullable) !== on.shown) emit({ ...state, data: show(on) });
      },
      reexecute: () => {
        void becauseUnless({ reason: 'stale', cause: { name: 'patch' } }, () => answerOrAsk(client, key, () => networkAnswer(client.query(query, variables, { ...context, requestPolicy: 'network-only' }))))
          .then((result) => optimism.answered(client, key, result));
        return true;
      },
    });
    // A watch of `connect(signal)` that follows a new client says so (`client`).
    const subscription = becauseUnless({ reason: 'call', cause: { name: artifact.name } }, () => client.query(query, variables, context)).subscribe((answer) => {
      if (missedElsewhere(answer, asked)) return;
      // What a cache has of the query in part is no answer: the rest is on its way (see `cachePartial`).
      if (cachePartial(answer) && answer.operation.context.requestPolicy !== 'cache-only') return;
      const result = carried(client, answerOf(answer));
      if (stopped || current !== watched) return;
      optimism.received(client, key, result);
      loading = !!(result.stale || (result as { fetching?: boolean }).fetching);
      if (result.data != null && !(result.error && watched.raw !== undefined)) watched.raw = result.data;
      const data = watched.raw !== undefined ? show(watched) : state.data;
      emit({ data, loading, error: result.error });
      // The kept data is not shown any more: the overlays held over it alone may go.
      if (watched.raw !== undefined && watched.kept) {
        watched.kept = undefined;
        optimism.moved(client);
      }
    });
    watched.stop = () => {
      subscription.unsubscribe();
      unwatch();
    };
    // A cached result is delivered at once, and the listener may have stopped or moved on then.
    if (stopped || current !== watched) watched.stop();
  };

  // `api.setDirectives()`: the argument watched now, asked again with the new values.
  let watching = first;
  const unheard = onDirectivesChange(client, () => {
    if (!stopped) because({ reason: 'directives', cause: { name: artifact.name } }, () => start(watching));
  });
  const stop = (() => {
    stopped = true;
    unheard();
    current?.stop();
    current = undefined;
  }) as Watching;
  stop.update = (arg) => {
    watching = arg;
    if (!stopped) start(arg);
  };
  // The first state is what `start` finds: loading, or the value of an argument that sends nothing.
  start(first);
  return stop;
}

function setDirectives(client: Client, values: DirectiveValues): void {
  // One api for every visitor: a change would reach all of them.
  if (isSharedClient(client)) {
    throw new Error(
      'tactiql: api.setDirectives() of a shared api (connect({ shared: true })) would change what every visitor\'s requests ' +
        'are sent with. Its values are fixed at connect; give one call others with its directives option: ' +
        'startQuery({ directives: { inContext: { country } } }).',
    );
  }
  changeDirectives(client, values);
}

const apis = new WeakMap<Client, Api>();

/**
 * Binds definitions, ad-hoc queries, mutations and subscriptions to a urql client. The
 * same client gives the same object, so components using that client share its cache,
 * its optimistic values and its preloads. Given options instead (`connect({ url })`), it
 * makes the client, one that `<Hydrate>` can send what it fetched from (see `hydration.ts`).
 */
export function connect(client: Client | ConnectOptions, given?: { readonly directives?: DirectiveValues }): Api {
  if (!isClient(client)) return connect(createClient(given?.directives ? { ...client, directives: given.directives } : client));
  // A client the app made itself (a urql Provider's): the values of the config's operation
  // directives it sends, given once. Other ones later are a change: `api.setDirectives()` says so.
  if (given?.directives) {
    const had = directiveValuesOf(client);
    if (had && !sameDirectives(client, given.directives)) {
      throw new Error(
        'tactiql: connect(client, { directives }) gives a client other values of the config\'s operation directives than it ' +
          'sends already. Change them with api.setDirectives(values): the queries on screen ask again with them.',
      );
    }
    if (!had) setDirectiveValues(client, given.directives);
  }
  let api = apis.get(client);
  if (api) return api;
  tagRequests(client);

  const run: Run = async (artifact, variables, options, reason = 'call') => {
    refuseInSharedCache(client, artifact.name);
    const signal = signalOf(options);
    if (signal?.aborted) throw abortReason(signal);
    // Every root field is excluded by its conditions: nothing is sent, the root holds nothing.
    if (skippedBy(artifact, variables)) return guardData(emptyRoot(artifact), artifact, variables);
    const context = withTypenames(artifact, { ...options?.context, requestPolicy: options?.requestPolicy ?? 'network-only' });
    const sent = sentVariables(variables);
    const query = toDocument(artifact);
    const { key } = createRequest(query, variables);
    // From the network: an answer to a request sent after this client's last write as of the
    // call, not one urql shares from before it (see ledger.ts).
    const since = context?.requestPolicy === 'network-only' ? lastWrite(client) : 0;
    // On a server that streams, an operation with parts answers with its first part (see `firstPartResult`).
    const inParts = !!artifact.parts?.length && streams(client);
    if (inParts) followParts(client);
    const first = inParts ? firstPartResult : firstResult;
    let result = carried(client, await first(because({ reason, cause: { name: artifact.name } }, () => client.query(query, variables, context)), signal, (answer) => answeredSince(client, answer, since)));
    optimism.fetched(client, key, result);
    // Requested before a mutation (or event) that changed one of its types settled, or
    // answered with an older request's response (a normalized cache hands it to the latest
    // operation of the key): older than that result, so the network is asked once more, as a
    // view would. A request sent after it settled is as new as it (see `fresh` in optimistic/answers.ts):
    // one of the key on its way, sent after the latest patch (a mutation's re-ask), is shared,
    // its answer taken and nothing sent (see ledger.ts).
    if (!result.error && optimism.outdated(client, key, artifact.typenames, result.data, artifact)) {
      const patched = optimism.patches(client);
      const onItsWay = answerOnItsWay(client, key, patched);
      const shared = onItsWay && (await untilAborted(onItsWay, signal));
      const ask = () => client.query(query, variables, { ...context, requestPolicy: 'network-only' });
      result = carried(client, shared ?? (await firstResult(because({ reason: 'stale', cause: { name: 'patch' } }, ask), signal, (answer) => answeredSince(client, answer, patched))));
      optimism.fetched(client, key, result);
    }
    // An operation with parts: the errors its parts brought are their `<Later>`'s (see parts.ts).
    const failed = inParts ? pageError(result.error) : result.error;
    if (failed) throw failed;
    // Its `<Later>` waits on the parts of these objects, which get their fields as they come.
    if (inParts) place(client, key, artifact, result.data, () => {}, false, result);
    return guardData(result.data, artifact, sent);
  };

  api = {
    client,

    preload: (value, ...rest) => apiCallsFor('api.preload()').preload(client, value, rest),

    async fetch(value, ...rest) {
      const compiled = definition(value, 'fetch');
      const [arg, options] = split(compiled, rest);
      const [variables, param] = definitionVariables(client, compiled, arg, callDirectives(options));
      const fetched = run(compiled.artifact, variables, options as FetchOptions | undefined);
      // `<Hydrate>` sends what this call brought, once it settles.
      if (!skippedBy(compiled.artifact, variables)) trackDefinition(client, createRequest(toDocument(compiled.artifact), variables).key, fetched);
      return compiled.read(await fetched, param);
    },

    async query(artifact, variables, read, options) {
      if (typeof artifact === 'function' || typeof variables !== 'function' || typeof read !== 'function') notCompiled('connect(client).query');
      // What the callback captures is evaluated with the variables, when the call runs, and
      // handed to its read: a later call changing those bindings does not reach this one.
      const [values, captured] = (variables as CompiledDefinition['variables'])(undefined);
      return (read as CompiledDefinition['read'])(await run(artifact as OperationArtifact, sentWith(client, artifact as OperationArtifact, values, callDirectives(options)), options), captured);
    },

    pages: (value, ...rest) => apiCallsFor('api.pages()').pages(client, run, value, rest),

    watch: (value, ...rest) => apiCallsFor('api.watch()').watch(client, value, rest),

    setDirectives: (values) => apiCallsFor('api.setDirectives()').setDirectives(client, values),

    accept(result, options) {
      optimism.storeFor('api.accept()').accept(client, result, options);
    },

    // Found at the call: the api may be made before the module of its first mutation loads the store.
    mutation: guardUncompiled(((...args) => mutationExecutor(client)(...args)) as Mutate, 'startMutation'),
    subscription: subscriptionStream(client),
  };
  apis.set(client, api);
  return api;
}
