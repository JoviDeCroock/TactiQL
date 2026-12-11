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
// lodash as @types/lodash 4.17 declares it, the overloads the fixtures use (libraryKeys.ts): a field is named by a string
// at a position built from `T` (`IterateeShorthand<T>`), and `get`'s path is tied to its object by what it returns.
declare module 'lodash' {
  type Many<T> = T | readonly T[];
  type PropertyName = string | number | symbol;
  type NotVoid = unknown;
  type PartialShallow<T> = { [P in keyof T]?: T[P] extends object ? object : T[P] };
  type IterateeShorthand<T> = PropertyName | [PropertyName, any] | PartialShallow<T>;
  type ListIterator<T, TResult> = (value: T, index: number, collection: List<T>) => TResult;
  type ListIteratee<T> = ListIterator<T, NotVoid> | IterateeShorthand<T>;
  type ListIterateeCustom<T, TResult> = ListIterator<T, TResult> | IterateeShorthand<T>;
  type ValueIteratee<T> = ((value: T) => NotVoid) | IterateeShorthand<T>;
  interface List<T> {
    readonly length: number;
    readonly [n: number]: T;
  }
  interface Dictionary<T> {
    [index: string]: T;
  }
  type GetFieldType<T, P> = P extends `${infer Left}.${infer Right}`
    ? Left extends keyof T ? GetFieldType<NonNullable<T[Left]>, Right> : undefined
    : P extends keyof T ? T[P] : undefined;
  export function sortBy<T>(collection: List<T> | null | undefined, ...iteratees: Array<Many<ListIteratee<T>>>): T[];
  export function orderBy<T>(collection: List<T> | null | undefined, iteratees?: Many<ListIterator<T, NotVoid> | PropertyName>, orders?: Many<boolean | 'asc' | 'desc'>): T[];
  export function filter<T>(collection: List<T> | null | undefined, predicate?: ListIterateeCustom<T, boolean>): T[];
  export function find<T>(collection: List<T> | null | undefined, predicate?: ListIterateeCustom<T, boolean>, fromIndex?: number): T | undefined;
  export function groupBy<T>(collection: List<T> | null | undefined, iteratee?: ValueIteratee<T>): Dictionary<T[]>;
  export function get<TObject extends object, TKey extends keyof TObject>(object: TObject, path: TKey | [TKey]): TObject[TKey];
  export function get<TObject, TPath extends string>(data: TObject, path: TPath): string extends TPath ? any : GetFieldType<TObject, TPath>;
}
// TanStack Table v8's types as it declares the parts the fixtures use: `accessorKey: (string & {}) | keyof TData`.
declare module '@tanstack/react-table' {
  interface CellContext<TData, TValue> {
    getValue(): TValue;
    row: { original: TData };
  }
  type ColumnDefTemplate<TProps> = string | ((props: TProps) => unknown);
  interface IdentifiedColumnDef<TData, TValue> {
    id?: string;
    header?: ColumnDefTemplate<{ column: { id: string }; rows: TData[] }>;
    cell?: ColumnDefTemplate<CellContext<TData, TValue>>;
  }
  type AccessorKeyColumnDef<TData, TValue> = IdentifiedColumnDef<TData, TValue> & { accessorKey: (string & {}) | keyof TData };
  type AccessorFnColumnDef<TData, TValue> = IdentifiedColumnDef<TData, TValue> & { accessorFn: (row: TData, index: number) => TValue };
  export type ColumnDef<TData, TValue = unknown> = AccessorKeyColumnDef<TData, TValue> | AccessorFnColumnDef<TData, TValue>;
  export interface TableOptions<TData> {
    data: TData[];
    columns: ColumnDef<TData, any>[];
    getCoreRowModel: () => unknown;
  }
  export interface Table<TData> {
    getRowModel(): { rows: { id: string; original: TData }[] };
  }
  export function useReactTable<TData>(options: TableOptions<TData>): Table<TData>;
  export function getCoreRowModel(): () => unknown;
}
// A chart whose data is typed any[], as recharts 2 types BarChart's (libraryAnyErrors.tsx).
declare module 'any-chart' {
  export function BarChart(props: { data: any[]; dataKey: string; width?: number }): JSX.Element;
  export function track(event: unknown): void;
  export function store(key: string, value: object): void;
}
