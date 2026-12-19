// What the fixture needs from the runtime the generated module imports.
declare module '@tactiql/runtime' {
  export const defineQuery: unknown;
  export const definePages: unknown;
  export const connect: unknown;
}
declare module '@tactiql/runtime/react' {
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
    signal?: AbortSignal;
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
  export interface StreamOptions<Typename extends string = string> {
    context?: object;
    refetch?: readonly Typename[];
  }
  export function temporaryId(): string;
  export const errorsOf: unknown;
  export const isStale: unknown;
  export const isRefreshing: unknown;
  export const QueryBoundary: unknown;
  export function Later(props: { pending?: unknown; fallback?: (error: Error, retry: () => void) => unknown; children?: unknown }): React.JSX.Element;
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
  export interface PreviousPages<T> {
    readonly pages: readonly T[];
    readonly hasPrevious: boolean;
    readonly loading: boolean;
    readonly error: Error | undefined;
    loadPrevious(): Promise<void>;
  }
  export interface EntityRef<Typename extends string = string> {
    readonly __typename: Typename;
  }
  export type ListRead =
    | readonly (object | null)[]
    | { readonly edges?: readonly (object | null)[] | null; readonly nodes?: readonly (object | null)[] | null }
    | null
    | undefined;
  export type FeedPages = readonly unknown[] | { readonly value: readonly unknown[] };
  export type FeedRead = { readonly pages: FeedPages; loadMore(): Promise<void> } | { readonly pages: FeedPages; loadPrevious(): Promise<void> };
  export interface MutationOptions<Optimistic = never, Typename extends string = string, Patch = never, Ref extends EntityRef<Typename> = EntityRef<Typename>> {
    context?: object;
    optimistic?: Optimistic;
    patch?: Patch;
    refetch?: false | readonly Typename[];
    remove?: Ref | readonly Ref[] | { from: ListRead | FeedRead; value: Ref | readonly Ref[] };
    insert?: {
      into: ListRead | FeedRead;
      value: object;
      edge?: Record<string, unknown>;
      at?: 'start' | 'end';
    };
  }
  export interface SubscriptionOptions<Typename extends string = string> {
    pause?: boolean;
    context?: object;
    refetch?: readonly Typename[];
    insert?: {
      into: ListRead | FeedRead;
      at?: 'start' | 'end';
    };
    remove?: true | Typename | { from: ListRead | FeedRead };
  }
}

declare module '@tactiql/runtime/testing' {
  export function mock<T>(data: unknown): T;
  // What the generated graphql.testing.ts imports; no fixture calls them.
  export type SchemaTable = object;
  export type MockFixture<Q, M, S> = { query?: Partial<Q>; mutation?: Partial<M>; subscription?: Partial<S> };
  export type ExactFixture<F, G> = unknown;
  export function bindMockClient<F>(table: SchemaTable): unknown;
}
