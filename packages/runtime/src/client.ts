/**
 * Queries outside components, on any urql client: what `defineQuery()` compiles to,
 * and what `connect(client)` returns. Nothing here imports a view library, so a Worker,
 * a script or a test can run definitions, ad-hoc queries, mutations and subscriptions.
 * The view bindings run definitions through `startQuery(definition, arg)` and share
 * what is kept per client here (the mutation executor, the record of preloads).
 */
import {
  CombinedError,
  createRequest,
  type Client,
  type DocumentInput,
  type GraphQLRequest,
  type Operation,
  type OperationContext,
  type OperationResult,
  type RequestPolicy,
} from '@urql/core';
import { filter, map, onEnd, pipe, subscribe as wonkaSubscribe, take, toPromise as wonkaPromise, type Source } from 'wonka';
import type { AcceptOptions } from './accept.ts';
import { guardData, sentVariables } from './guard.ts';
import { createClient, isClient, isSharedClient, refuseInSharedCache, streams, trackDefinition, type ConnectOptions } from './hydration.ts';
import { pageError } from './parts.ts';
import { followParts, place } from './parts-slot.ts';
import { notCompiled, toDocument, withTypenames, type MutationOptions, type OperationArtifact, type QueryErrorEntry, type SubscriptionOptions } from './index.ts';
import { now } from './clock.ts';
import { callDirectives, changeDirectives, contextOf, directiveValuesOf, noteAskedIn, onDirectivesChange, sameDirectives, sentWith, setDirectiveValues, valuesSentBy, withDirectives, type DirectiveValues } from './directives.ts';
import { answeredSince, lastWrite } from './ledger.ts';
import * as optimism from './views.ts';
import { answerOnItsWay, answerOrAsk, because, becauseUnless, isRestoredPart, operationOf, tagOf, tagRequests } from './reasons.ts';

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

type Mutate = (artifact?: OperationArtifact, field?: string, variables?: Record<string, unknown>, options?: MutationOptions<unknown, string, unknown>) => Promise<unknown>;
type Subscribe = (artifact?: OperationArtifact, field?: string, variables?: Record<string, unknown>, options?: StreamOptions) => AsyncIterable<unknown>;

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

const NO_VARIABLES: Record<string, unknown> = Object.freeze({}) as Record<string, unknown>;

/**
 * The signal a call is cancelled with: its `signal` option, or the one urql's own option
 * names (`context.fetchOptions.signal`), which urql's fetch exchange replaces with its own.
 */
function signalOf(options: { signal?: AbortSignal | undefined; context?: Partial<OperationContext> | undefined } | undefined): AbortSignal | undefined {
  if (options?.signal) return options.signal;
  const fetchOptions = options?.context?.fetchOptions;
  return typeof fetchOptions === 'object' ? (fetchOptions.signal ?? undefined) : undefined;
}

/** What a call cancelled by its signal rejects with. */
function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('This operation was aborted', 'AbortError');
}

/** `promise`, or the signal's abort reason once it aborts first. */
export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(abortReason(signal));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/**
 * Whether a result is what a cache made of the part of a query it has: Graphcache, given the
 * schema, hands out what it has with `null` where it lacks a nullable field, marked
 * `partial`. It is not the query's answer: only a query that asked for `partial: true`
 * shows it; under `cache-only` it is what is not in the cache (see `answerOf`).
 */
export const cachePartial = (result: { error?: unknown; operation?: Operation | undefined }): boolean =>
  !result.error && result.operation?.context?.meta?.cacheOutcome === 'partial';

/**
 * A result as an answer to its query: a cache's partial result under `cache-only` is a miss
 * (no data, no error), which is what that policy hands out for a request the cache lacks.
 */
export function answerOf<R extends OperationResult>(result: R): R {
  return cachePartial(result) && result.operation.context.requestPolicy === 'cache-only' ? { ...result, data: undefined } : result;
}

/**
 * A response with neither data nor errors (`{ "data": null }`, which GraphQL servers do not
 * send) is a failure, with an error that says so: nothing can be shown, and asking again at
 * once would get the same. Not a stale result, nor what `cache-only` finds missing.
 */
export function emptyFailure<R extends OperationResult>(result: R): R {
  if (result.error || result.stale || result.data != null || result.operation?.context?.requestPolicy === 'cache-only') return result;
  return { ...result, error: new CombinedError({ networkError: new Error('The response has neither data nor errors.'), response: undefined }) };
}

/**
 * Whether a result is a query's final answer: not stale, not an empty answer asked again
 * (see `reasking` in optimistic.ts), nothing more to come, not a cache's partial result (see `cachePartial`).
 */
export const finalAnswer = (result: OperationResult): boolean =>
  !result.stale && !optimism.reasking(result) && !result.hasNext && (!cachePartial(result) || result.operation.context.requestPolicy === 'cache-only');

type ResultSource = { subscribe(onResult: (result: OperationResult) => void): { unsubscribe(): void } };

/**
 * Whether a result is another operation's read of the cache: a reader of the same request
 * (a component that subscribes again, a live query) read the cache while this one asked
 * the network. urql hands every result of a key to every subscriber of the key, but a
 * request that asked the network (`network-only`, `cache-and-network`) is answered by the
 * network: by its own operation, or by another one's request it shares (urql sends one).
 */
export function othersCacheHit(result: OperationResult, own: Operation | undefined): boolean {
  const policy = own?.context.requestPolicy;
  if (policy !== 'network-only' && policy !== 'cache-and-network') return false;
  const outcome = result.operation?.context.meta?.cacheOutcome;
  if (outcome !== 'hit' && outcome !== 'partial') return false;
  const mine = tagOf(own)?.id;
  return mine !== undefined && tagOf(result.operation)?.id !== mine;
}

/**
 * The first answer of a request a mutation's patch asks again (`network-only`): urql's
 * `toPromise()`, without another reader's cache read of the key (see `othersCacheHit`).
 */
export function networkAnswer(source: ResultSource): Promise<OperationResult> {
  const own = operationOf(source);
  return wonkaPromise(pipe(source as unknown as Source<OperationResult>, filter((result) => !result.stale && !result.hasNext && !othersCacheHit(result, own)), take(1)));
}

/**
 * The first final answer of a query (see `finalAnswer`), or undefined when its source ends
 * without one (another reader tore the request down). urql's `toPromise()` would take a
 * cache's partial result for it. Given the policy it asked with, a `cache-only` read of the
 * same request that missed meanwhile is not its answer (see `missedElsewhere`); nor is one
 * `accept` declines (an answer to a request sent before a write, see ledger.ts). `alsoAnswers`
 * takes a result that is no final answer too (a feed's first page: restored data, `restoredBySsr`).
 */
export function completeResult(
  source: ResultSource,
  asked?: RequestPolicy,
  accept: (result: OperationResult) => boolean = () => true,
  alsoAnswers?: (result: OperationResult) => boolean,
): Promise<OperationResult | undefined> {
  const own = operationOf(source);
  const answers = (result: OperationResult) =>
    (finalAnswer(result) || !!alsoAnswers?.(result)) && !othersCacheHit(result, own) && (asked === undefined || !missedElsewhere(result, asked)) && accept(result);
  return wonkaPromise(pipe(source as unknown as Source<OperationResult>, filter(answers), map(answerOf), take(1)));
}

/**
 * The first answer of a query with parts (`artifact.parts`, see parts.ts): its first payload
 * from the network (`hasNext: true`, every field outside the parts), or a final answer. A
 * cache's copy of a first payload is not one (urql's document cache keeps the first payload
 * of a stream torn down midway: nothing more comes to it), unless a server sent it (a first part
 * of `stream: true`, whose rest follows in the page). The request stays read here until
 * its response is complete, or until `stop()` (a reader of the call site took over): letting
 * go after the first payload would tear the stream down. What comes after its answer, while it
 * reads, goes to `later` (a call site without a hook of its own hears of the parts there).
 * `alsoAnswers` takes a result that is no answer otherwise (a feed's first page: restored data,
 * complete, `restoredBySsr`); the request is read on until its refresh is complete. `now` is the
 * answer when it came as the request was subscribed to (restored data, a cache's), before the
 * promise settles.
 */
export function firstPart(
  source: ResultSource,
  asked?: RequestPolicy,
  later?: (result: OperationResult) => void,
  accept: (result: OperationResult) => boolean = () => true,
  alsoAnswers?: (result: OperationResult) => boolean,
): { promise: Promise<OperationResult | undefined>; stop(): void; readonly now: OperationResult | undefined } {
  const own = operationOf(source);
  let now: OperationResult | undefined;
  const answers = (result: OperationResult) =>
    !othersCacheHit(result, own) && (asked === undefined || !missedElsewhere(result, asked)) && accept(result) &&
    (finalAnswer(result) || !!alsoAnswers?.(result) || (!!result.hasNext && !result.stale && result.data != null && (result.operation.context.meta?.cacheOutcome !== 'hit' || isRestoredPart(result))));
  let subscription: { unsubscribe(): void } | undefined;
  let stopped = false;
  const stop = () => {
    stopped = true;
    subscription?.unsubscribe();
  };
  const promise = new Promise<OperationResult | undefined>((resolve) => {
    let answered = false;
    subscription = pipe(
      source as unknown as Source<OperationResult>,
      onEnd(() => !answered && resolve(undefined)),
      wonkaSubscribe((result) => {
        if (!answered && answers(result)) {
          answered = true;
          now = answerOf(result);
          resolve(now);
        } else if (answered && !result.stale) later?.(answerOf(result));
        // Complete: let go once urql's fetch read on from it. Let go of while urql hands the
        // result out, the fetch aborts while urql still holds the body, and the body's
        // AbortError reaches no one (an unhandled rejection in a browser).
        if (answered && !result.hasNext && !result.stale) queueMicrotask(stop);
      }),
    );
    if (stopped) subscription.unsubscribe();
  });
  return {
    promise,
    stop,
    get now() {
      return now;
    },
  };
}

/**
 * The first final answer of a query (see `completeResult`). With a signal that aborts first it
 * rejects with the signal's reason and lets go of the request: urql tears it down when nothing
 * else reads it, which aborts the fetch. A result after that reaches nothing of this call.
 */
export function firstResult(source: ResultSource, signal: AbortSignal | undefined, accept: (result: OperationResult) => boolean = () => true): Promise<OperationResult> {
  if (!signal) return completeResult(source, undefined, accept) as Promise<OperationResult>;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortReason(signal));
    let done = false;
    let subscription: { unsubscribe(): void } | undefined;
    const finish = () => {
      done = true;
      signal.removeEventListener('abort', abort);
      subscription?.unsubscribe();
    };
    const abort = () => {
      if (done) return;
      finish();
      reject(abortReason(signal));
    };
    signal.addEventListener('abort', abort, { once: true });
    const own = operationOf(source);
    subscription = source.subscribe((result) => {
      if (done || !finalAnswer(result) || othersCacheHit(result, own) || !accept(result)) return;
      finish();
      resolve(answerOf(result));
    });
    // Answered while subscribing (the cache had it): let go of it now.
    if (done) subscription.unsubscribe();
  });
}

/**
 * On a server that streams (`connect({ stream: true })`), the first answer of a query with
 * parts: its first part (see `firstPart`), as `firstResult` gives the complete one. The rest of
 * the response is read on, until it ended (its last part, a failure, a cut stream), or until
 * `signal` aborts: the objects of the first part get the parts' fields as they come (see
 * `place` in parts.ts), and `<Hydrate>` sends them.
 */
function firstPartResult(source: ResultSource, signal: AbortSignal | undefined, accept: (result: OperationResult) => boolean): Promise<OperationResult> {
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  const { promise, stop } = firstPart(source, undefined, undefined, accept);
  if (!signal) return promise as Promise<OperationResult>;
  return new Promise((resolve, reject) => {
    // Aborted, before the first part or after it: the rest is let go of (urql tears the request
    // down when nothing else reads it), and a call still waiting rejects.
    signal.addEventListener('abort', () => {
      stop();
      reject(abortReason(signal));
    }, { once: true });
    void promise.then((result) => resolve(result as OperationResult));
  });
}

/**
 * The first final answer of a query (see `completeResult`), or undefined when its source ends
 * without one (another reader tore the request down). When `signal` aborts first it rejects
 * with the signal's reason and lets go of the request, as `firstResult` does.
 */
export function abortableResult(source: ResultSource, signal: AbortSignal, accept: (result: OperationResult) => boolean = () => true): Promise<OperationResult | undefined> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortReason(signal));
    let done = false;
    let subscription: { unsubscribe(): void } | undefined;
    const settle = (result: OperationResult | undefined) => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', abort);
      resolve(result);
    };
    const abort = () => {
      if (done) return;
      done = true;
      subscription?.unsubscribe();
      reject(abortReason(signal));
    };
    signal.addEventListener('abort', abort, { once: true });
    const own = operationOf(source);
    subscription = pipe(
      source as unknown as Source<OperationResult>,
      filter((result) => finalAnswer(result) && !othersCacheHit(result, own) && accept(result)),
      map(answerOf),
      take(1),
      onEnd(() => settle(undefined)),
      wonkaSubscribe(settle),
    );
  });
}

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
    if (check()) throw new Error(`tactiql: ${call} was called while rendering. Call it from an event handler or an effect, ${instead}; rendering again must not start a request.`);
  }
}

/** How long a preload stands in for the first request of a render with a network policy. */
const PRELOAD_WINDOW = 30_000;

/**
 * Successful preloads expire in insertion order. Failures are separate because a
 * cache can keep a partial answer until the network replaces it.
 */
const preloads = new WeakMap<Client, { ready: Map<number, number>; failed: Set<number> }>();

function freshPreload(at: number, time: number): boolean {
  return at <= time && time - at < PRELOAD_WINDOW;
}

/**
 * What a preload of this request means for the first render that asks for it, until one
 * commits: `ready` when it found the result less than 30 seconds ago (a render whose
 * policy, its own or the client's, is `network-only` or `cache-and-network` reads it
 * from the cache instead of requesting it again); `failed` when its result had an error,
 * which the cache may keep (a render requests it again, whatever its policy).
 */
export function preloaded(client: Client, key: number): 'ready' | 'failed' | undefined {
  const entries = preloads.get(client);
  if (!entries) return undefined;
  if (entries.failed.has(key)) return 'failed';
  const at = entries.ready.get(key);
  if (at === undefined) return undefined;
  if (freshPreload(at, now())) return 'ready';
  entries.ready.delete(key);
  return undefined;
}

/** A render that used a preload committed: the next one requests as its policy says. */
export function consumePreload(client: Client, key: number): void {
  const entries = preloads.get(client);
  entries?.ready.delete(key);
  entries?.failed.delete(key);
  const byName = unusedPreloads.get(client);
  for (const [name, preload] of byName ?? []) if (preload.key === key) byName!.delete(name);
}

/** How soon after a preload a render of the same definition with other variables is taken for one that meant to use it. */
const MISMATCH_WINDOW = 5_000;

/**
 * In development, the latest preload of each operation on each client that no render has
 * used yet, by operation name: a render of the same definition with other variables soon
 * after is told it sends a second request (see `warnPreloadMismatch`).
 */
const unusedPreloads = new WeakMap<Client, Map<string, { key: number; variables: Record<string, unknown>; at: number }>>();
const warnedMismatches = new Set<string>();

function rememberPreload(client: Client, artifact: OperationArtifact, key: number, variables: Record<string, unknown>): void {
  // An api made for every request (`shared: true`): one request's preload is no other request's render's to use.
  if (process.env.NODE_ENV === 'production' || isSharedClient(client)) return;
  let byName = unusedPreloads.get(client);
  if (!byName) unusedPreloads.set(client, (byName = new Map()));
  byName.set(artifact.name, { key, variables: sentVariables(variables), at: now() });
}

/**
 * Warns, in development and once per pair of requests, when a render asks for an
 * operation with other variables than a preload of it made moments before and not used
 * since: the argument given to `api.preload()` and to `startQuery()` differ, and the
 * render sends a second request. (Key order and `undefined` members do not count: the
 * request key ignores them.) It names the variables that differ, not their values: a value
 * may be a visitor's token, and a server's console is its logs.
 */
export function warnPreloadMismatch(client: Client, artifact: OperationArtifact, key: number, variables: Record<string, unknown>): void {
  if (process.env.NODE_ENV === 'production') return;
  const preload = unusedPreloads.get(client)?.get(artifact.name);
  if (!preload || preload.key === key || now() - preload.at > MISMATCH_WINDOW) return;
  const pair = `${artifact.name}:${preload.key}:${key}`;
  if (warnedMismatches.has(pair)) return;
  warnedMismatches.add(pair);
  const sent = sentVariables(variables);
  const differ = [...new Set([...Object.keys(sent), ...Object.keys(preload.variables)])]
    .filter((name) => JSON.stringify(sent[name]) !== JSON.stringify(preload.variables[name]))
    .map((name) => `$${name}`);
  const names = differ.length < 2 ? differ.join('') : `${differ.slice(0, -1).join(', ')} and ${differ.at(-1)}`;
  console.warn(
    `tactiql: ${artifact.name} renders with another value of ${names || 'its variables'} than a preload of it ${now() - preload.at} ms before ` +
      'that nothing has used: this render sends a second request. Give api.preload() and ' +
      'startQuery() the same argument (in a router, compute it once, from the route, for both).',
  );
}

/** A server request can make a signal of its own. Tracking it must not keep the request's client and cache alive. */
type SessionSignal = { peek(): Client | null };
const sessionSignals = new Set<WeakRef<SessionSignal>>();
let forgotten: FinalizationRegistry<WeakRef<SessionSignal>> | undefined;
const checkedClients = new WeakSet<Client>();
const clientNumbers = new WeakMap<Client, number>();
let clientCount = 0;

/** A `connect(signal)`'s signal: the development check compares components' clients with its value. */
export function registerSession(signal: SessionSignal): void {
  const ref = new WeakRef(signal);
  sessionSignals.add(ref);
  forgotten ??= new FinalizationRegistry((entry) => sessionSignals.delete(entry));
  forgotten.register(signal, ref);
}

/** The last client of a signal. Even after it is collected we must know the signal had a client before. */
const hydratedSessions = new WeakMap<SessionSignal, WeakRef<Client>>();

/**
 * In the browser, a `<Hydrate>` renders with this client: whether it is the value of a
 * `connect(signal)`'s signal that held another client when a `<Hydrate>` last rendered
 * with it (another account; a sign-out in between unmounted every boundary). Then it
 * replaced that client, and what the server rendered for that one is not its own.
 */
export function replacedInSession(client: Client): boolean {
  let replaced = false;
  for (const ref of sessionSignals) {
    const signal = ref.deref();
    if (!signal || signal.peek() !== client) continue;
    const last = hydratedSessions.get(signal);
    if (last?.deref() === client) continue;
    if (last) replaced = true;
    hydratedSessions.set(signal, new WeakRef(client));
  }
  return replaced;
}

const endpointOf = (client: Client): string => client.createRequestOperation('query', createRequest('{__typename}', {})).context.url;
/** A client as a warning names it: a number (in the order the check met them) and its endpoint. */
function nameOf(client: Client): string {
  let number = clientNumbers.get(client);
  if (number === undefined) clientNumbers.set(client, (number = ++clientCount));
  return `client #${number} (${endpointOf(client)})`;
}

/**
 * Warns, in development and once per client, when a component starts a query on a client
 * that is not the value of a `connect(signal)`'s signal but has its endpoint: a second
 * `new Client()` left in a Provider, while live queries follow the signal. Two
 * `connect(signal)`s on purpose (two endpoints) do not warn: a client of another endpoint
 * than every signal's is not one of theirs.
 */
export function checkSessionClient(client: Client, name: string): void {
  if (process.env.NODE_ENV === 'production' || !sessionSignals.size || checkedClients.has(client)) return;
  const current: Client[] = [];
  for (const ref of sessionSignals) {
    const other = ref.deref()?.peek();
    if (other === client) return;
    if (other) current.push(other);
  }
  if (!current.length) return;
  checkedClients.add(client);
  const endpoint = endpointOf(client);
  const theirs = current.find((each) => endpointOf(each) === endpoint);
  if (!theirs) return;
  console.warn(
    `tactiql: ${name} starts on ${nameOf(client)}, and the signal given to connect(signal) holds ${nameOf(theirs)} for the same ` +
      'endpoint: live queries follow the signal, and this component does not. Render the Provider with the signal\'s value ' +
      '(<Provider value={session.value}>, in a component that re-renders when it changes) instead of a client of its own.',
  );
}

function recordPreload(client: Client, key: number, outcome: number | 'failed'): void {
  let entries = preloads.get(client);
  if (!entries) preloads.set(client, (entries = { ready: new Map(), failed: new Set() }));
  // A hover may never lead to a mount. Drop expired keys as new ones arrive,
  // without a timer per hover. A refreshed key goes to the back of the map.
  entries.ready.delete(key);
  if (outcome === 'failed') entries.failed.add(key);
  else {
    entries.failed.delete(key);
    for (const [old, at] of entries.ready) {
      if (freshPreload(at, outcome)) break;
      entries.ready.delete(old);
    }
    entries.ready.set(key, outcome);
  }
  for (const listener of preloadListeners) listener(client, key);
}

/** Told when a preload finds its result or fails: live queries nobody observes read the cache again (see `signals.ts`). */
const preloadListeners = new Set<(client: Client, key: number) => void>();

/** Calls `listener` whenever a preload settles; returns what stops that. */
export function onPreload(listener: (client: Client, key: number) => void): () => void {
  preloadListeners.add(listener);
  return () => void preloadListeners.delete(listener);
}

/**
 * What `refetch`, `errorsOf` and `isStale` know of a value handed out outside the view
 * bindings: a live query (`api.live()`) and the data it shows. The bindings ask here
 * first, so the generated functions take them whichever runtime is configured.
 */
export interface Target {
  refetch(requestPolicy: 'network-only' | 'cache-and-network'): Promise<void>;
  errors(): readonly QueryErrorEntry[];
  stale(): boolean;
  /** Whether the network is being asked again for the data it shows, not by a poll (`isRefreshing`). */
  refreshing?(): boolean;
}

const targets = new WeakMap<object, Target>();

/** Registers what `refetch` and the others do for a value (see `Target`). */
export function registerTarget(value: unknown, target: Target): void {
  if ((typeof value === 'object' && value !== null) || typeof value === 'function') targets.set(value as object, target);
}

/** The target a value was registered with, if any. */
export function targetOf(value: unknown): Target | undefined {
  return (typeof value === 'object' && value !== null) || typeof value === 'function' ? targets.get(value as object) : undefined;
}

/**
 * Whether data fetched with `before` has the shape a request with `after` gets: no
 * variable of an `@include` condition differs.
 */
export function sameShape(artifact: OperationArtifact, before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>): boolean {
  return (artifact.guards ?? []).every((name) => !!before[name] === !!after[name]);
}

/**
 * Whether a result answers a request sent to the network, rather than being read from a
 * cache: urql's document cache and Graphcache mark what they hand out of the cache.
 */
export const fromNetwork = (result: OperationResult): boolean => {
  // A `cache-only` read never reaches the network; urql hands its answer, a miss too, to
  // everything subscribed to the same request (see `readCache`).
  if (result.operation?.context.requestPolicy === 'cache-only') return false;
  const outcome = result.operation?.context.meta?.cacheOutcome;
  return outcome !== 'hit' && outcome !== 'partial';
};

/** Whether each client has no cache exchange, once known (see `cacheless` in the bindings). */
const cachelessClients = new WeakMap<Client, boolean>();

/** Whether a client has no cache exchange, as far as known; with `known`, records it. */
export function cachelessFrom(client: Client, known?: boolean): boolean | undefined {
  if (known !== undefined) cachelessClients.set(client, known);
  return cachelessClients.get(client);
}

/** Told of every answer from the network of any client (see `onNetworkAnswer`). */
const answerListeners = new Set<(client: Client) => void>();

/**
 * Calls `listener` with the client of every query answer from the network that reaches the
 * runtime (`api.fetch()`, a component, a preload): the cache may hold something new. Live
 * queries nobody observes read it again (see `signals.ts`). Returns what stops it.
 */
export function onNetworkAnswer(listener: (client: Client) => void): () => void {
  answerListeners.add(listener);
  return () => void answerListeners.delete(listener);
}

/** Who hears of each answer from the network, by client and request key (see `onAnswer`). */
const listeners = new WeakMap<Client, Map<number, Set<(result: OperationResult) => void>>>();

/**
 * Calls `listener` with every answer from the network for this request that reaches the
 * runtime (a refetch, a poll, the first load), until the returned function is called. A
 * call site whose urql hook does not subscribe (see `cacheless` in the bindings) learns of
 * new results this way.
 */
export function onAnswer(client: Client, key: number, listener: (result: OperationResult) => void): () => void {
  let byKey = listeners.get(client);
  if (!byKey) listeners.set(client, (byKey = new Map()));
  let set = byKey.get(key);
  if (!set) byKey.set(key, (set = new Set()));
  set.add(listener);
  return () => {
    set.delete(listener);
    if (!set.size && byKey.get(key) === set) byKey.delete(key);
  };
}

/**
 * The errors of the latest answer from the network, by client and request key, while it
 * had any. A normalized cache (Graphcache) keeps the data of a result with errors and not
 * its errors: what it hands out of the cache later (another mount, a cache-first read)
 * looks clean, so a strict query would show data the server sent with errors, and
 * `errorsOf` would be empty. urql's document cache keeps the whole result, errors included.
 * An error is never dropped because a cache answered: those answers carry them again,
 * until an answer from the network without errors replaces them.
 */
const networkErrors = new WeakMap<Client, Map<number, CombinedError>>();
/**
 * Of those, the errors that came with data: the ones a cache can have lost while keeping
 * the data. A request that failed without data (the network was down during a refresh)
 * left the cache as it was: what it still holds is an earlier answer, which that failure
 * says nothing about, so it is shown as it was and the query asks again.
 */
const partialErrors = new WeakMap<Client, Map<number, CombinedError>>();
/** The failures `failureOf` made of results, so a result handed out again is the same failure. */
const noAnswers = new WeakMap<OperationResult, OperationResult>();

/**
 * A response with neither data nor errors (`{ "data": null }`, which GraphQL servers do
 * not send) is a failure: nothing can be shown. Every way of running a query, a feed's
 * page and a subscription's event treats it as one, so it is never handed out as data.
 */
export function failureOf<R extends OperationResult>(result: R): R {
  if ((typeof result.data === 'object' && result.data !== null) || result.error) return result;
  let failed = noAnswers.get(result);
  if (!failed) {
    failed = { ...result, error: new CombinedError({ networkError: new Error('The response has neither data nor errors.'), response: undefined }) };
    noAnswers.set(result, failed);
  }
  return failed as R;
}

/**
 * Whether a result is an answer to a query: the network's, or a cache's that kept one (urql's
 * document cache keeps a response without data as it came). Not the answer of a `cache-only`
 * read, which may have missed (see `readCache`), nor one marked stale or still fetching while
 * a request is on its way, nor one with more to come, nor an empty answer asked again (see
 * `reasking` in optimistic.ts).
 */
const isAnswer = (result: OperationResult): boolean =>
  result.operation.context.requestPolicy !== 'cache-only' && !result.stale && !result.hasNext && !(result as { fetching?: boolean }).fetching && !optimism.reasking(result);

/**
 * A subscription's event: urql merges each payload into the event before it, so one with
 * neither data nor errors hands out the data of that event again (the same object), or
 * none on the first. It is a failure, as a query's response with neither is (`failureOf`).
 * The end of the stream (`completes`) is checked before this.
 */
export function eventOf(result: OperationResult, previous: OperationResult | undefined): OperationResult {
  if (result.error || (result.data != null && result.data !== previous?.data)) return result;
  return failureOf({ ...result, data: undefined });
}

/** Results already counted, so a result handed out again (a hook renders again) does not count twice. */
const noted = new WeakSet<OperationResult>();
/** Results with the errors they carry again, so a result keeps one identity across renders. */
const carriedFor = new WeakMap<OperationResult, { error: CombinedError; result: OperationResult }>();

/**
 * A result for a query reached the runtime: an answer from the network sets or clears the
 * errors of its key, and an answer of a cache that lost them gets them back (see `networkErrors`).
 */
export function carried<R extends OperationResult | null | undefined>(client: Client, result: R): R {
  if (!result || !result.operation || result.operation.kind !== 'query') return result;
  const { key } = result.operation;
  // An answer with neither data nor errors is a failure (see `failureOf`).
  if (isAnswer(result)) result = failureOf(result as OperationResult) as R & OperationResult;
  // The data carries the values of its call's own `directives` option (see `valuesOfData`).
  noteAskedIn(client, result.operation, result.data);
  if (fromNetwork(result)) {
    if (!result.stale && !result.hasNext && !noted.has(result)) {
      noted.add(result);
      // A cache exchange marks what it passes on to the network (`miss`); nothing marks it without one.
      if (!cachelessClients.has(client)) cachelessClients.set(client, result.operation.context.meta?.cacheOutcome === undefined);
      let byKey = networkErrors.get(client);
      let partial = partialErrors.get(client);
      // Another request can change what a render would find before it uses the preload.
      const preload = preloads.get(client);
      if (result.error) {
        preload?.ready.delete(key);
        if (!byKey) networkErrors.set(client, (byKey = new Map()));
        byKey.set(key, result.error);
        if (result.data != null) {
          if (!partial) partialErrors.set(client, (partial = new Map()));
          partial.set(key, result.error);
        }
      } else if (result.data != null) {
        preload?.failed.delete(key);
        byKey?.delete(key);
        partial?.delete(key);
      }
      for (const listener of [...(listeners.get(client)?.get(key) ?? [])]) listener(result);
      for (const listener of [...answerListeners]) listener(client);
    }
    return result;
  }
  const error = result.error ? undefined : partialErrors.get(client)?.get(key);
  if (!error) return result;
  const known = carriedFor.get(result);
  if (known?.error === error) return known.result as R;
  const withError = { ...result, error } as OperationResult;
  carriedFor.set(result, { error, result: withError });
  return withError as R;
}

/**
 * The error of the latest answer from the network for a request of the client, until one
 * without errors: one key is one result, and its error is that result's, whoever asked.
 */
export function failedWith(client: Client, key: number): CombinedError | undefined {
  return networkErrors.get(client)?.get(key);
}

/**
 * Reads what the cache holds for a request without sending anything, or nothing when that
 * read could do harm. urql hands the answer of a `cache-only` read to everything subscribed
 * to the same request: a miss replaces what a mounted hook holds (a failure, most of all,
 * which a cache does not keep) with an answer without data or error. After a failure from
 * the network there is nothing to read (an answer of the cache would carry the error again,
 * see `carried`), so it is not read.
 */
export function readCache(client: Client, query: DocumentInput, variables: Record<string, unknown>, context?: Partial<OperationContext>): OperationResult | null {
  const { key } = createRequest(query, variables);
  if (networkErrors.get(client)?.has(key)) return null;
  return carried(client, client.readQuery(query, variables, { ...context, requestPolicy: 'cache-only' }));
}

/**
 * The answer of a `cache-only` read that missed, handed to a reader that asked with another
 * policy: urql hands it to everything subscribed to the same request (see `readCache`). It
 * has neither data nor error, and answers nothing that reader asked.
 */
export const missedElsewhere = (result: { operation?: Operation | undefined; data?: unknown; error?: unknown }, asked: RequestPolicy | undefined): boolean =>
  !!result.operation && result.data == null && !result.error && result.operation.context.requestPolicy === 'cache-only' && asked !== 'cache-only';

/** The request policy a query of this client gets when the call names none: the client's default. */
export function requestPolicyOf(client: Client, request: GraphQLRequest, policy: RequestPolicy | undefined): RequestPolicy {
  return policy ?? client.createRequestOperation('query', request).context.requestPolicy;
}

const mutators = new WeakMap<Client, Mutate>();
const warnedScalars = new Set<string>();

/**
 * A mutation that returns no object (no types in its result) changes nothing on screen
 * and refetches nothing, unless its options say what it changes: said once per call site.
 */
function warnScalar(artifact: OperationArtifact, field: string, options: MutationOptions<unknown, string, unknown> | undefined): void {
  if (artifact.typenames?.length || warnedScalars.has(artifact.name)) return;
  if (options?.optimistic !== undefined || options?.patch !== undefined || options?.remove !== undefined || options?.insert !== undefined || options?.refetch !== undefined) return;
  warnedScalars.add(artifact.name);
  console.warn(
    `tactiql: ${field}() returns no object (${artifact.name}): nothing on screen changes and nothing refetches when it succeeds. ` +
      `Add { refetch: ['Todo'] } with the types it changes, { remove: todo } for what it deletes, or { refetch: false } when it ` +
      'changes nothing on screen.',
  );
}

/**
 * The mutation executor of a client: compiled `mutation.field(args, options)` calls it as
 * `mutation(artifact, "field", variables, options)`. One per client, shared by
 * `startMutation()` and `connect(client).mutation`, so optimistic values reach every
 * component mounted on the client.
 */
export function mutationExecutor(client: Client): Mutate {
  let executor = mutators.get(client);
  if (executor) return executor;
  tagRequests(client);
  const mutate: Mutate = (artifact, field, variables = NO_VARIABLES, options) => {
    if (!artifact || field === undefined) notCompiled('startMutation');
    // The client's values of the config's operation directives, as they are when it is sent.
    variables = sentWith(client, artifact, variables, callDirectives(options));
    const literal = options?.optimistic;
    if (process.env.NODE_ENV !== 'production') {
      if (literal !== undefined && !artifact.optimistic) {
        throw new Error(
          `tactiql: ${artifact.name} was called with an optimistic value the compiler did not see. Write it as an object ` +
            'literal in the call itself, e.g. mutation.toggleTodo({ id }, { optimistic: { id, done: true } }), so the ' +
            'compiler can select its fields and tell the runtime how to find its objects.',
        );
      }
      if (options?.patch !== undefined && !artifact.patch) {
        throw new Error(
          `tactiql: ${artifact.name} was called with a patch the compiler did not see. Write it as an object literal in the ` +
            "call itself, e.g. mutation.addComment({ issueId, body }, { patch: { __typename: 'Issue', id: issueId, commentCount: n } }), " +
            'so the compiler can check its objects and fields and tell the runtime how to find them.',
        );
      }
      warnScalar(artifact, field, options);
    }
    // Without the artifact's typenames: urql's document cache refetches the queries of
    // every type in `additionalTypenames` on any result, a failed one included. The
    // types in the result's data are enough, and a failure changed nothing.
    const source = because({ reason: 'call', cause: { name: field } }, () => client.mutation(toDocument(artifact), variables, { ...options?.context, tactiqlMutation: true }));
    // The guard compares later reads with what is sent now, not with what the variables hold then.
    const sent = sentVariables(variables);
    /**
     * Its failure: urql's error, or for a response with neither data nor errors (`{ "data":
     * null }`) one that says so. `{ "data": { "field": null } }` is a success.
     */
    const failureOf = (result: OperationResult): CombinedError | undefined =>
      result.error ?? (typeof result.data === 'object' && result.data !== null
        ? undefined
        : new CombinedError({ networkError: new Error(`${artifact.name}: the response has neither data nor errors.`), response: undefined }));
    const pending = optimism.start(client, artifact, {
      optimistic: artifact.optimistic ? literal : undefined,
      patch: artifact.patch ? options?.patch : undefined,
      remove: options?.remove,
      insert: options?.insert as optimism.Request['insert'],
      refetch: options?.refetch,
      // Its result updates only the results asked in the values it is sent with.
      context: contextOf(toDocument(artifact), variables),
    });
    return new Promise((resolve, reject) => {
      // Settled where the result leaves the exchanges, before any refetch it causes is sent.
      source.subscribe((result) => {
        if (result.hasNext) return;
        const failure = failureOf(result);
        if (failure) {
          // Taken back before the call rejects: what shows when it does is the server's.
          pending.fail();
          reject(failure);
          return;
        }
        // What it asks for again (its `refetch` option, the lists it changed) is for this mutation.
        because({ reason: 'mutation', cause: { name: field }, after: tagOf(result.operation)?.id }, () =>
          pending.confirm((result.data as Record<string, unknown>)[field] ?? null, result.data));
        try {
          resolve(guardData(result.data as Record<string, unknown>, artifact, sent)[field]);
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
 * Subscribes to a urql source and learns when it ends, which `source.subscribe()` does
 * not tell: urql's sources follow the Wonka protocol (a function given a sink; the
 * signal `0` ends, `{ tag: 0 }` starts with a talkback, `{ tag: 1 }` pushes a value;
 * the talkback pulls with `0` and closes with `1`), which is what `subscribe` builds on.
 */
function observe<T>(source: unknown, push: (value: T) => void, end: () => void): { unsubscribe(): void } {
  type Signal = 0 | { tag: 0; 0: (signal: 0 | 1) => void } | { tag: 1; 0: T };
  let talkback: (signal: 0 | 1) => void = () => {};
  let ended = false;
  (source as (sink: (signal: Signal) => void) => void)((signal) => {
    if (ended) return;
    if (signal === 0) {
      ended = true;
      end();
    } else if (signal.tag === 0) (talkback = signal[0])(0);
    else {
      push(signal[0]);
      if (!ended) talkback(0);
    }
  });
  return {
    unsubscribe() {
      if (ended) return;
      ended = true;
      talkback(1);
    },
  };
}

/**
 * Whether a subscription result only tells that the stream completed: urql's
 * `subscriptionExchange` ends a stream by handing out the last event again, merged with
 * `hasNext: false` (the same data object). It is not another event. A result with an
 * error is never only that: a last payload with errors and no data (`hasNext: false`)
 * comes merged with the previous event's data too, and its error ends the stream.
 */
export function completes(result: OperationResult, previous: OperationResult | undefined): boolean {
  return !result.error && result.hasNext === false && previous !== undefined && result.data === previous.data;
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

/** `[arg, rest...]` of a call that takes the definition's argument only when it has one. */
function split(definition: CompiledDefinition | CompiledFeedDefinition, rest: readonly unknown[]): [arg: unknown, after: unknown] {
  return definition.arity ? [rest[0], rest[1]] : [undefined, rest[0]];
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

  const run = async (artifact: OperationArtifact, variables: Record<string, unknown>, options: FetchOptions | undefined, reason: 'call' | 'page' = 'call') => {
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
    // view would. A request sent after it settled is as new as it (see `fresh` in optimistic.ts):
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

    preload(value, ...rest) {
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
    },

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

    pages(value, ...rest) {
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
    },

    watch(value, ...rest) {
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
    },

    setDirectives(values) {
      // One api for every visitor: a change would reach all of them.
      if (isSharedClient(client)) {
        throw new Error(
          'tactiql: api.setDirectives() of a shared api (connect({ shared: true })) would change what every visitor\'s requests ' +
            'are sent with. Its values are fixed at connect; give one call others with its directives option: ' +
            'startQuery({ directives: { inContext: { country } } }).',
        );
      }
      changeDirectives(client, values);
    },

    accept(result, options) {
      optimism.storeFor('api.accept()').accept(client, result, options);
    },

    mutation: mutationExecutor(client),
    subscription: subscriptionStream(client),
  };
  apis.set(client, api);
  return api;
}
