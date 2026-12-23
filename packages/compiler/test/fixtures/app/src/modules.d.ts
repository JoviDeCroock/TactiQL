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
  export function useReducer<S, A>(reducer: (state: S, action: A) => S, initial: S): [S, (action: A) => void];
  // Class components (QA of Dec 11).
  export class Component<P = {}, S = {}> {
    constructor(props: P);
    readonly props: Readonly<P>;
    state: Readonly<S>;
    setState(state: Partial<S>): void;
    render(): unknown;
  }
  export class PureComponent<P = {}, S = {}> extends Component<P, S> {}
  // Code splitting.
  export function lazy<P>(load: () => Promise<{ default: (props: P) => JSX.Element | null }>): (props: P) => JSX.Element | null;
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
}
// A table library, reduced to what the TACTIQL1001 plain-rows recipe uses.
declare module '@tanstack/react-table' {
  export function createColumnHelper<T>(): { accessor<V>(read: (row: T) => V, column: { id: string }): { read: (row: T) => V } };
  export function useReactTable<T>(options: { data: readonly T[]; columns: { read: (row: T) => unknown }[] }): { rows: unknown[] };
}
