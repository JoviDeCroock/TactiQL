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
import type { ReadonlySignal } from '@preact/signals-core';
import type { Client, OperationContext } from '@urql/core';
import { type Api, type CompiledFeedDefinition, connect as connectCore, isFeedDefinition, targetOf } from './client.ts';
import type { ConnectOptions } from './hydration.ts';
import { NO_ERRORS } from './errors.ts';
import type { QueryErrorEntry, RefetchOptions } from './index.ts';
import type { DirectiveValues } from './directives.ts';
import { isSignal, live, liveArgs } from './signals/live.ts';
import { type LiveFeed, liveFeed } from './signals/feeds.ts';
import { type SessionApi, sessionApi } from './signals/sessions.ts';

export { type LiveFeed, type LivePreviousFeed } from './signals/feeds.ts';
export { type SessionApi } from './signals/sessions.ts';

export { defineQuery, definePages, isDefinition, isFeedDefinition } from './client.ts';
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
