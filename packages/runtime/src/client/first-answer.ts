/**
 * The first answer of a query: what counts as one (not a cache's partial result, not an empty answer
 * asked again), the first part of a query in parts, and a call cancelled by its signal.
 */
import * as optimism from '../views.ts';
import { CombinedError, type Operation, type OperationContext, type OperationResult, type RequestPolicy } from '@urql/core';
import { isRestoredPart, operationOf, tagOf } from '../reasons.ts';
import { filter, map, onEnd, pipe, type Source, subscribe as wonkaSubscribe, take, toPromise as wonkaPromise } from 'wonka';
import { missedElsewhere } from './answers.ts';

/**
 * The signal a call is cancelled with: its `signal` option, or the one urql's own option
 * names (`context.fetchOptions.signal`), which urql's fetch exchange replaces with its own.
 */
export function signalOf(options: { signal?: AbortSignal | undefined; context?: Partial<OperationContext> | undefined } | undefined): AbortSignal | undefined {
  if (options?.signal) return options.signal;
  const fetchOptions = options?.context?.fetchOptions;
  return typeof fetchOptions === 'object' ? (fetchOptions.signal ?? undefined) : undefined;
}

/** What a call cancelled by its signal rejects with. */
export function abortReason(signal: AbortSignal): unknown {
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
export function firstPartResult(source: ResultSource, signal: AbortSignal | undefined, accept: (result: OperationResult) => boolean): Promise<OperationResult> {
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
