// React's and Preact's modules, for fixtures that import their hooks (under other names too).
declare module 'react' {
  export type ReactNode = unknown;
  export interface Context<T> {
    (props: { value: T; children?: unknown }): JSX.Element;
    readonly Provider: (props: { value: T; children?: unknown }) => JSX.Element;
    readonly Consumer: (props: { children: (value: T) => unknown }) => JSX.Element;
    displayName?: string;
  }
  export function createContext<T>(value: T): Context<T>;
  export function useContext<T>(context: Context<T>): T;
  export function use<T>(context: Context<T>): T;
  export function useMemo<T>(compute: () => T, deps: readonly unknown[]): T;
  export function useCallback<T>(fn: T, deps: readonly unknown[]): T;
  export function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  export function useState<S>(initial: S | (() => S)): [S, (value: S | ((previous: S) => S)) => void];
  export function useReducer<S, A, I>(reducer: (state: S, action: A) => S, initial: I, init: (initial: I) => S): [S, (action: A) => void];
  export function useRef<T>(initial: T): { current: T };
  export function useId(): string;
  export function useSyncExternalStore<T>(subscribe: (change: () => void) => () => void, snapshot: () => T): T;
  // Code splitting, and the wrappers a lazily loaded component may be made with.
  export interface ExoticComponent<P> {
    (props: P): JSX.Element | null;
    readonly $$typeof: symbol;
  }
  export function lazy<P>(load: () => Promise<{ default: (props: P) => JSX.Element | null }>): ExoticComponent<P>;
  export function memo<P>(component: (props: P) => JSX.Element | null): ExoticComponent<P>;
  export function forwardRef<P, R>(render: (props: P, ref: R) => JSX.Element | null): ExoticComponent<P>;
  export function Suspense(props: { fallback?: unknown; children?: unknown }): JSX.Element;
}
// A package that exports a JSON of its own: not the global (QA13 #3).
declare module 'json-package' {
  export const JSON: { stringify(value: unknown): string };
}
declare module 'preact/compat' {
  export function lazy<P>(load: () => Promise<{ default: (props: P) => JSX.Element | null }>): (props: P) => JSX.Element | null;
}
declare module 'next/dynamic' {
  type Loaded<P> = ((props: P) => JSX.Element | null) | { default: (props: P) => JSX.Element | null };
  type Loader<P> = () => Promise<Loaded<P>>;
  export default function dynamic<P>(
    loader: Loader<P> | { loader: Loader<P> },
    options?: { ssr?: boolean; loading?: () => JSX.Element | null },
  ): (props: P) => JSX.Element | null;
}
// A package's component, which a loader may load: outside the project.
declare module 'lazy-package' {
  export default function PackageDetails(props: { todo: { text: string } }): JSX.Element;
}
declare module 'preact' {
  export type ComponentChildren = unknown;
  export interface Context<T> {
    readonly Provider: (props: { value: T; children?: unknown }) => JSX.Element;
    readonly Consumer: (props: { children: (value: T) => unknown }) => JSX.Element;
  }
  export function createContext<T>(value: T): Context<T>;
}
declare module 'preact/hooks' {
  import type { Context } from 'preact';
  export function useContext<T>(context: Context<T>): T;
  export function useMemo<T>(compute: () => T, deps: readonly unknown[]): T;
  export function useState<S>(initial: S | (() => S)): [S, (value: S | ((previous: S) => S)) => void];
}
