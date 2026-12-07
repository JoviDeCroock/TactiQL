// What the fixture needs from the runtime the generated module imports.
declare module '@nogql/runtime/react' {
  export const startQuery: unknown;
  export const startPages: unknown;
  export const refetch: unknown;
  export const startMutation: unknown;
  export const startSubscription: unknown;
  export const defineQuery: unknown;
  export const connect: unknown;
  export interface Client {
    readonly url: string;
  }
  export interface FetchOptions {
    requestPolicy?: 'cache-first' | 'cache-and-network' | 'network-only';
    context?: object;
  }
  export interface WatchState<T> {
    readonly data: T | undefined;
    readonly loading: boolean;
    readonly error: Error | undefined;
  }
  export interface Watching<A = unknown> {
    (): void;
    update(arg: A): void;
  }
  export interface StreamOptions {
    context?: object;
  }
  export const errorsOf: unknown;
  export const isStale: unknown;
  export const QueryBoundary: unknown;
  export function useAction<A extends unknown[], R>(
    action: (...args: A) => Promise<R>,
  ): readonly [run: (...args: A) => Promise<R | undefined>, pending: boolean, error: Error | undefined];
  export interface QueryOptions {
    requestPolicy?: 'cache-first' | 'cache-and-network' | 'network-only';
    partial?: boolean;
    pollInterval?: number;
    keepPrevious?: boolean;
    pause?: never;
  }
  export interface PagesOptions {
    partial?: boolean;
    keepPrevious?: boolean;
  }
  export interface QueryErrorEntry {
    readonly message: string;
    readonly path: readonly (string | number)[] | undefined;
    readonly extensions: Readonly<Record<string, unknown>> | undefined;
  }
  export interface RefetchOptions {
    requestPolicy?: 'network-only' | 'cache-and-network';
  }
  export interface Pages<T> {
    readonly pages: readonly T[];
    readonly hasMore: boolean;
    readonly loading: boolean;
    readonly error: Error | undefined;
    loadMore(): Promise<void>;
  }
  export interface MutationOptions<Optimistic = never> {
    context?: object;
    optimistic?: Optimistic;
  }
  export interface SubscriptionOptions {
    pause?: boolean;
    context?: object;
  }
}

declare module '@nogql/runtime/testing' {
  export function mock<T>(data: unknown): T;
}
