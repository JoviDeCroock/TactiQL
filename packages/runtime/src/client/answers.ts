/**
 * What the runtime keeps of each client's answers: the errors of a key's latest answer from the
 * network, the listeners of answers, the targets of `refetch` outside the view bindings, and reads of
 * the cache that send nothing.
 */
import * as optimism from '../views.ts';
import type { OperationArtifact, QueryErrorEntry } from '../index.ts';
import { type Client, CombinedError, createRequest, type DocumentInput, type GraphQLRequest, type Operation, type OperationContext, type OperationResult, type RequestPolicy } from '@urql/core';
import { noteAskedIn } from '../directives.ts';
import { preloads } from './preloads.ts';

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
export const networkErrors = new WeakMap<Client, Map<number, CombinedError>>();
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

/**
 * Subscribes to a urql source and learns when it ends, which `source.subscribe()` does
 * not tell: urql's sources follow the Wonka protocol (a function given a sink; the
 * signal `0` ends, `{ tag: 0 }` starts with a talkback, `{ tag: 1 }` pushes a value;
 * the talkback pulls with `0` and closes with `1`), which is what `subscribe` builds on.
 */
export function observe<T>(source: unknown, push: (value: T) => void, end: () => void): { unsubscribe(): void } {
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
 * comes merged with the previous event's data too, and its error ends the stream. A normalized
 * cache makes a new object of the data: there the result is marked before it (see `eventsApart` in graphcache.ts).
 */
export function completes(result: OperationResult, previous: OperationResult | undefined): boolean {
  if (result.error || result.hasNext !== false || previous === undefined) return false;
  return result.data === previous.data || (result.operation.context as { tactiqlEnded?: boolean }).tactiqlEnded === true;
}
