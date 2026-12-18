// React's and Preact's modules, for fixtures that import their hooks (under other names too). These are stubs, not
// the packages' types: this ambient `react` wins over @types/react, so a type it lacks (`FC`, `ComponentType`) is an
// error type here, not React's. What React's own types give a component (`FC<P>`, `forwardRef<T, P>`, ...) is tested
// against the real declarations in fixtures/libraries (libraries.test.ts).
declare module 'react' {
  export type ReactNode = unknown;
  // A component's props, as React's types infer them (looseHandoff*.tsx: `ComponentProps<typeof BarChart>` types the rows unknown).
  export type ComponentProps<T> = T extends (props: infer P) => unknown ? P : never;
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
  // Class components (QA of Dec 11).
  export class Component<P = {}, S = {}> {
    constructor(props: P);
    readonly props: Readonly<P>;
    state: Readonly<S>;
    setState(state: Partial<S>): void;
    render(): unknown;
  }
  export class PureComponent<P = {}, S = {}> extends Component<P, S> {}
  // Code splitting, and the wrappers a lazily loaded component may be made with.
  export interface ExoticComponent<P> {
    (props: P): JSX.Element | null;
    readonly $$typeof: symbol;
  }
  // As React's: the component's type is inferred from what the loader gives, its props from the component.
  export function lazy<T extends (props: any) => JSX.Element | null>(load: () => Promise<{ default: T }>): ExoticComponent<Parameters<T>[0]>;
  export function memo<P>(component: (props: P) => JSX.Element | null): ExoticComponent<P>;
  // React's order of type arguments: the instance first, then the props.
  export type Ref<T> = ((instance: T | null) => void) | { current: T | null } | null;
  export function forwardRef<T, P>(render: (props: P, ref: Ref<T>) => JSX.Element | null): ExoticComponent<P>;
  export function Suspense(props: { fallback?: unknown; children?: unknown }): JSX.Element;
  // An element given new props (copyProps.tsx).
  export function cloneElement<P>(element: JSX.Element, props?: Partial<P>): JSX.Element;
  // The DOM's attributes, as React declares them (children-columns fixtures: a prop the DOM takes is no key).
  export interface HTMLAttributes<T> { className?: string | undefined; id?: string | undefined; title?: string | undefined; onClick?: (event: { target: T }) => void }
  export interface SVGAttributes<T> { fill?: string | undefined; stroke?: string | undefined; name?: string | undefined; onClick?: (event: { target: T }) => void }
}
// A package that exports a JSON of its own: not the global (QA13 #3).
declare module 'json-package' {
  export const JSON: { stringify(value: unknown): string };
}
declare module 'preact/compat' {
  export function lazy<T extends (props: any) => JSX.Element | null>(load: () => Promise<{ default: T }>): (props: Parameters<T>[0]) => JSX.Element | null;
}
declare module 'next/dynamic' {
  type Component = (props: any) => JSX.Element | null;
  type Loader<T> = () => Promise<T | { default: T }>;
  export default function dynamic<T extends Component>(
    loader: Loader<T> | { loader: Loader<T> },
    options?: { ssr?: boolean; loading?: () => JSX.Element | null },
  ): (props: Parameters<T>[0]) => JSX.Element | null;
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
// zustand 5's API, the shapes the store fixtures use (kept*.tsx), without its mutator types.
declare module 'zustand' {
  type SetState<T> = (partial: T | Partial<T> | ((state: T) => T | Partial<T> | void), replace?: false) => void;
  export interface StoreApi<T> {
    setState: SetState<T>;
    getState: () => T;
    getInitialState: () => T;
    subscribe: (listener: (state: T, previousState: T) => void) => () => void;
  }
  export type StateCreator<T> = ((set: SetState<T>, get: () => T, api: StoreApi<T>) => T) & { $$storeMutators?: unknown };
  type ExtractState<S> = S extends { getState: () => infer T } ? T : never;
  export type UseBoundStore<S extends StoreApi<unknown>> = { (): ExtractState<S>; <U>(selector: (state: ExtractState<S>) => U): U } & S;
  export function create<T>(): (initializer: StateCreator<T>) => UseBoundStore<StoreApi<T>>;
  export function create<T>(initializer: StateCreator<T>): UseBoundStore<StoreApi<T>>;
}
declare module 'zustand/middleware' {
  import type { StateCreator } from 'zustand';
  export function devtools<T>(initializer: StateCreator<T>, options?: { name?: string }): StateCreator<T>;
  export function persist<T>(initializer: StateCreator<T>, options: { name: string }): StateCreator<T>;
  export function subscribeWithSelector<T>(initializer: StateCreator<T>): StateCreator<T>;
}
declare module 'zustand/middleware/immer' {
  import type { StateCreator } from 'zustand';
  export function immer<T>(initializer: StateCreator<T>): StateCreator<T>;
}
// TanStack Table v8's types as it declares the parts the fixtures use (table*.tsx, library*.ts): `accessorKey: (string & {}) | keyof
// TData` in a column definition, and the column helper's `accessor`.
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
  export interface ColumnHelper<T> {
    accessor<K extends keyof T>(key: K, column?: { header?: string }): ColumnDef<T>;
    accessor<V>(read: (row: T) => V, column: { id: string; header?: string }): ColumnDef<T>;
  }
  export function createColumnHelper<T>(): ColumnHelper<T>;
  export interface Row<T> { id: string; original: T; getValue(column: string): unknown }
  export interface Table<T> { getRowModel(): { rows: Row<T>[] } }
  export function getCoreRowModel<T>(): (table: Table<T>) => unknown;
  export function useReactTable<T>(options: { data: T[]; columns: ColumnDef<T, any>[]; getCoreRowModel: (table: Table<T>) => unknown; getRowId?: (row: T) => string }): Table<T>;
}
// recharts 3.11.3, the declarations the chart fixtures use (rechartsCharts.tsx), copied from its types/
// (util/typedDataKey.d.ts, util/types.d.ts, state/chartDataSlice.d.ts, chart/BarChart.d.ts, cartesian/Bar.d.ts,
// cartesian/XAxis.d.ts, polar/Pie.d.ts) without the props the fixtures do not set. Not a dependency (it brings 43
// packages and real React types this project stubs): test/rechartsTypes.test.ts holds the copy to an install of it.
declare module 'recharts' {
  export type TypedDataKey<DataPointType = any, DataValueType = unknown> = unknown extends DataPointType ? string | number | ((obj: DataPointType) => DataValueType) : string extends keyof DataPointType ? string | number | ((obj: DataPointType) => DataValueType) : {
    [K in keyof DataPointType]: DataPointType[K] extends DataValueType ? K extends string | number ? K : never : never;
  }[keyof DataPointType] | (DataPointType extends ReadonlyArray<infer E> ? (E extends DataValueType ? `${number}` : never) : never) | ((obj: DataPointType) => DataValueType);
  export type DataKey<DataPointType, DataValueType = any> = TypedDataKey<DataPointType, DataValueType>;
  export type ChartData<DataPointType = unknown> = ReadonlyArray<DataPointType>;
  export interface DataProvider<DataPointType> {
    data?: ChartData<DataPointType>;
  }
  export interface DataConsumer<DataPointType, DataValueType> {
    dataKey?: DataKey<DataPointType, DataValueType>;
  }
  export interface CartesianChartProps<DataPointType = unknown> extends DataProvider<DataPointType> {
    width?: number | string;
    height?: number | string;
    children?: unknown;
  }
  export const BarChart: <DataPointType = any>(props: CartesianChartProps<DataPointType>) => JSX.Element;
  export interface BarProps<DataPointType, ValueAxisType> extends DataProvider<DataPointType> {
    dataKey?: DataKey<DataPointType, ValueAxisType>;
    fill?: string;
  }
  export const Bar: <DataPointType = any, ValueAxisType = any>(props: BarProps<DataPointType, ValueAxisType>) => JSX.Element;
  export interface XAxisProps<DataPointType = any, DataValueType = any> extends DataConsumer<DataPointType, DataValueType> {
    tickFormatter?: (value: any, index: number) => string;
  }
  export const XAxis: <DataPointType = any, DataValueType = any>(props: XAxisProps<DataPointType, DataValueType>) => JSX.Element;
  export interface PieProps<DataPointType = any, DataValueType = any> extends DataProvider<DataPointType>, DataConsumer<DataPointType, DataValueType> {
    nameKey?: DataKey<DataPointType, DataValueType>;
  }
  // The tooltip, as recharts types it in brief: `payload`'s items hold the row (`payload?: any`), `content` takes an
  // element or a function (childColumnsTooltip.tsx).
  export interface Payload<TValue, TName> { value?: TValue; name?: TName; color?: string; payload?: any }
  export interface TooltipProps<TValue, TName> {
    active?: boolean;
    label?: any;
    payload?: ReadonlyArray<Payload<TValue, TName>>;
    content?: JSX.Element | ((props: TooltipProps<TValue, TName>) => unknown);
    contentStyle?: { color?: string; padding?: number };
  }
  export const Tooltip: <TValue = any, TName = any>(props: TooltipProps<TValue, TName>) => JSX.Element;
  export const Pie: {
    <DataPointType = any, DataValueType = any>(outsideProps: PieProps<DataPointType, DataValueType>): JSX.Element;
    (outsideProps: PieProps<any, any>): JSX.Element;
  };
}
// PrimeReact 10.9.9's DataTable and Column, the parts the children-as-columns fixtures use (childColumns*.tsx), as
// datatable/datatable.d.ts and column/column.d.ts declare them: a table generic in its rows, and a column that is not,
// naming its field by a plain string and drawing a cell by a function given the row typed any.
declare module 'column-table' {
  import { Component, type HTMLAttributes } from 'react';
  // (React's ReactNode is a union of what renders; this project's react stub types it unknown, which would swallow the
  // function in `body`'s union.)
  type ReactNode = string | number | boolean | null | undefined | JSX.Element;
  export interface ColumnBodyOptions { rowIndex: number; field: string }
  export interface ColumnSortEvent { data: any; field: string; order: 1 | 0 | -1 | null | undefined }
  export interface ColumnProps {
    field?: string | undefined;
    sortField?: string | undefined;
    filterField?: string | undefined;
    sortable?: boolean | undefined;
    style?: { width?: string; minWidth?: string } | undefined;
    header?: ReactNode | ((options: { props: ColumnProps }) => ReactNode);
    body?: ReactNode | ((data: any, options: ColumnBodyOptions) => ReactNode);
    sortFunction?(event: ColumnSortEvent): any[];
  }
  export class Column extends Component<ColumnProps, any> {}
  interface DataTableValue extends Record<string, any> {}
  interface DataTableValueArray extends Array<DataTableValue> {}
  export interface DataTableFilterMetaData { value: any; matchMode: string | undefined }
  export interface DataTableFilterMeta { [key: string]: DataTableFilterMetaData }
  export interface DataTableHeaderTemplateOptions<TValue extends DataTableValueArray> { props: DataTableBaseProps<TValue> }
  interface DataTableBaseProps<TValue extends DataTableValueArray> extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
    value?: TValue | undefined;
    // What React renders, or a function the table calls with its options (renderedSlot.tsx).
    header?: ReactNode | ((options: DataTableHeaderTemplateOptions<TValue>) => ReactNode);
    footer?: ReactNode | ((options: DataTableHeaderTemplateOptions<TValue>) => ReactNode);
    children?: ReactNode;
    className?: string | undefined;
    dataKey?: string | undefined | ((data: any) => string);
    sortField?: string | undefined;
    sortOrder?: 1 | 0 | -1 | null | undefined;
    groupRowsBy?: string | undefined;
    rowGroupMode?: string | undefined;
    globalFilterFields?: string[] | undefined;
    filters?: DataTableFilterMeta | undefined;
    exportFilename?: string | undefined;
    scrollable?: boolean | undefined;
    tableStyle?: { minWidth?: string; width?: string } | undefined;
    onRowClick?(event: { data: DataTableValue; index: number }): void;
  }
  export class DataTable<TValue extends DataTableValueArray> extends Component<DataTableBaseProps<TValue>, any> {}
}
// A chart whose data is typed any[], as recharts 2 types BarChart's (libraryAnyErrors.tsx).
declare module 'any-chart' {
  export function BarChart(props: { data: any[]; dataKey: string; width?: number }): JSX.Element;
  export function track(event: unknown): void;
  export function store(key: string, value: object): void;
  export function plot(rows: readonly unknown[]): void;
  // Generic in what it is given: alone, as a test's `expect<T>(actual: T)`; beside a key that nothing ties to its fields.
  export function check<T>(actual: T): { equals(expected: T): boolean };
  export function sortRows<T>(rows: readonly T[], key: string): T[];
}
// A small grid library that calls its callbacks with the rows inside its own types (`info.row.original`, a row's
// `parent`), the way table libraries do (libraryCallbackReach*.tsx).
declare module 'row-grid' {
  export interface Row<T> { id: string; original: T; parent?: Row<T>; getValue(key: string): unknown }
  export interface CellInfo<T, V> { row: Row<T>; rows: Row<T>[]; getValue(): V }
  export interface Column<T, V = unknown> {
    key?: keyof T & string;
    read?: (item: T) => V;
    render?: (info: CellInfo<T, V>) => unknown;
    compare?: (a: Row<T>, b: Row<T>) => number;
  }
  export interface Columns<T> {
    column<V = unknown>(def: Column<T, V>): Column<T, V>;
    // A helper that may also keep rows (sealedHelperKept.tsx): handed some, it gives them back.
    add(...items: T[]): void;
    from(source: () => readonly T[]): void;
    group(): Columns<T>;
    rows(): T[];
    readonly current: T | undefined;
    each(visit: (item: T) => void): void;
  }
  export function columnsOf<T>(items?: readonly T[]): Columns<T>;
  export function useGrid<T>(options: { items: readonly T[]; columns: readonly Column<T, any>[]; childrenOf?: (item: T) => readonly T[] | undefined }): { rows: Row<T>[] };
}
// ramda 0.32 (types-ramda), the declarations of `sortBy`, `indexBy` and `prop` it takes data first and keys before it.
declare module 'ramda' {
  type Ord = number | string | boolean | Date;
  export function sortBy<T>(fn: (a: T) => Ord, list: readonly T[]): T[];
  export function sortBy<T>(fn: (a: T) => Ord): (list: readonly T[]) => T[];
  export function indexBy<T, K extends string | number = string>(fn: (a: T) => K, list: readonly T[]): { [key in K]: T };
  export function prop<K extends PropertyKey>(prop: K): <U extends { [P in K]?: unknown }>(obj: U) => U[K];
  type ValueOfUnion<T> = T extends infer U ? U[keyof U] : never;
  export function keys<T extends object>(x: T): Array<keyof T>;
  export function values<T extends object>(obj: T): ValueOfUnion<T>[];
  export function toPairs<O extends object>(obj: O): Array<{ [key in keyof O]: [key, O[key]] }[keyof O]>;
  export function clone<T>(value: T): T;
  export function pick<U, Keys extends keyof U>(names: readonly Keys[], obj: U): Pick<U, Keys>;
  type Assign<L, R> = { [K in keyof L | keyof R]: K extends keyof R ? R[K] : K extends keyof L ? L[K] : never };
  export function mergeRight<L extends object, R extends object>(l: L, r: R): Assign<L, R>;
  export function pluck<
    K extends keyof U,
    U extends C[keyof C extends string ? keyof C : number],
    C extends { [k: string]: Record<string, any> } | ReadonlyArray<Record<string, any> | readonly any[]>,
  >(prop: K, collection: C): keyof C extends string ? { [CK in keyof C]: C[CK] extends Record<K, any> ? C[CK][K] : never } : Array<U[K]>;
}
declare module 'remeda' {
  type KeysOfUnion<T> = T extends T ? keyof T : never;
  type SortProjection<T> = (x: T) => unknown;
  type SortRule<T> = SortProjection<T> | readonly [projector: SortProjection<T>, direction: 'asc' | 'desc'];
  export function sortBy<T>(data: readonly T[], ...rules: readonly SortRule<T>[]): T[];
  export function prop<T, Key extends KeysOfUnion<T>>(key: Key): (data: T) => T[Key];
  type Merge<T, S> = Omit<T, keyof S> & S;
  export function merge<T, Source>(data: T, source: Source): Merge<T, Source>;
  export function merge<Source>(source: Source): <T>(data: T) => Merge<T, Source>;
  export function set<T, K extends keyof T>(data: T, key: K, value: T[K]): { [P in keyof T]: T[P] };
  export function pick<T extends object, const Keys extends readonly (keyof T)[]>(data: T, keys: Keys): { [P in Keys[number]]: T[P] };
}
declare module 'any-copy' {
  export function mergeAll<T extends object, S extends object>(target: T, source: S): Record<string, T[keyof T] | S[keyof S]>;
}
// A grid whose component is a generic class, as AG Grid's `AgGridReact<TData>` is (classGrid*.tsx): its columns name a
// field by a path type built from the row's (`ColDefField<TData>`), and take a renderer typed `any`. `FunctionGrid` is
// the same props on a generic function component.
declare module 'class-grid' {
  import { Component } from 'react';
  type Keys<T> = Extract<keyof T, string>;
  type OwnPaths<T> = { [K in Keys<T>]: `${K}` }[Keys<T>];
  type NestedPaths<T, D extends unknown[]> = D['length'] extends 2 ? never : {
    [K in Keys<T>]: T[K] extends ((...args: any[]) => any) | undefined ? never
      : T[K] extends readonly unknown[] | null | undefined ? `${K}.${number}`
      : T[K] extends object | null | undefined ? `${K}.${FieldPaths<NonNullable<T[K]>, [...D, unknown]>}` : never;
  }[Keys<T>];
  export type FieldPaths<T, D extends unknown[] = []> = OwnPaths<T> | NestedPaths<T, D>;
  export interface CellParams<TData> { data: TData | undefined; value: unknown }
  export interface ColDef<TData = any> {
    field?: FieldPaths<TData>;
    headerName?: string;
    valueGetter?: (params: CellParams<TData>) => unknown;
    cellRenderer?: any;
  }
  export interface GridProps<TData = any> {
    rowData?: TData[] | null;
    columnDefs?: ColDef<TData>[] | null;
    getRowId?: (params: { data: TData }) => string;
  }
  export class Grid<TData = any> extends Component<GridProps<TData>> {}
  export function FunctionGrid<TData = any>(props: GridProps<TData>): JSX.Element;
  // MUI X declares its grids as a const typed by call signatures (`declare const DataGrid: DataGridComponent`), with more
  // props than the compiler looks into for a component's slots (wideGrid*.tsx).
  type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  export type WideGridProps<TData> = GridProps<TData> & { rows?: readonly TData[] } & { [K in `option${Digit}${Digit}`]?: string };
  interface WideGridComponent {
    <TData = any>(props: WideGridProps<TData>): JSX.Element;
    propTypes?: any;
  }
  export const WideGrid: WideGridComponent;
}
// react-data-grid 7's types as it declares the parts the fixtures use (dataGrid*.tsx): a plain `string` key, a cell function
// given `{ row }`, and columns typed with `NoInfer<R>`, so a function written in them gets `NoInfer<Todo>` rows.
declare module 'data-grid' {
  export interface RenderCellProps<TRow> { row: TRow; rowIdx: number }
  export interface Column<TRow> {
    readonly key: string;
    readonly name: string;
    readonly renderCell?: ((props: RenderCellProps<TRow>) => unknown) | null;
  }
  export interface DataGridProps<R> {
    columns: readonly Column<NoInfer<R>>[];
    rows: readonly R[];
  }
  export function DataGrid<R>(props: DataGridProps<R>): JSX.Element;
}
// The types a library can wrap its row in (libraryMarkers.tsx): each is the row's data, as `NoInfer<R>` is (data-grid).
declare module 'marker-grids' {
  type Simplify<T> = { [K in keyof T]: T[K] } & {};
  export function ReadonlyGrid<R>(props: { rows: readonly R[]; cell: (row: Readonly<R>) => unknown }): JSX.Element;
  export function PartialGrid<R>(props: { rows: readonly R[]; cell: (row: Partial<R>) => unknown }): JSX.Element;
  export function EmptyGrid<R>(props: { rows: readonly R[]; cell: (row: R & {}) => unknown }): JSX.Element;
  export function SimplifyGrid<R>(props: { rows: readonly R[]; cell: (row: Simplify<R>) => unknown }): JSX.Element;
  export function PickGrid<R>(props: { rows: readonly R[]; cell: (row: Pick<R, Extract<'text', keyof R>>) => unknown }): JSX.Element;
  export function MaskGrid<R>(props: { rows: readonly R[]; cell: (row: R, shown: { [K in keyof R]?: boolean }) => unknown }): JSX.Element;
}
// A table that gets its rows back from a getter typed any and reads them by its columns' `dataKey`, or hands them to a
// `cellRenderer` typed any (react-virtualized's Table and Column): the rows reach the table through a getter's return
// value, not a rows prop.
declare module 'getter-table' {
  export function Table(props: { rowCount: number; rowGetter: (info: { index: number }) => any; children?: unknown }): JSX.Element;
  export function Column(props: { dataKey: string; cellRenderer?: (cell: { rowData: any; cellData: any }) => unknown }): JSX.Element;
  export function pick(choose: () => unknown): void;
  export function subscribe(listener: (...args: any[]) => void): void;
}
// A select that calls functions it is given with its options (react-select's `getOptionLabel`, an `Option` component
// given the option's props), has its own `components.Option`, and takes its options in groups (`{ label, options }`).
declare module 'option-select' {
  export interface OptionProps<Option> { data: Option; label: string; children?: unknown }
  export interface GroupBase<Option> { readonly label?: string; readonly options: readonly Option[] }
  export function Select<Option>(props: {
    options: readonly (Option | GroupBase<Option>)[];
    getOptionLabel?: (option: Option) => string;
    Option?: (props: OptionProps<Option>) => JSX.Element;
    formatGroupLabel?: (group: GroupBase<Option>) => string;
  }): JSX.Element;
  export const components: { Option: <Option>(props: OptionProps<Option>) => JSX.Element };
}
// Another package's element given what `option-select` hands an `Option` component.
declare module 'option-other' {
  export function Item(props: { data: unknown; label: string; children?: unknown }): JSX.Element;
}
// Generic functions of a package that take the rows at their own type parameter (papaparse's `unparse`, react-hook-form's
// `useForm({ values })`), next to ones whose result holds them and ones that compare an item with them.
declare module 'rows-out' {
  export function unparse<T>(data: readonly T[], config?: { delimiter?: string }): string;
  export function useEditor<T>(options: { values?: T; mode?: 'onBlur' | 'onChange' }): { register(name: string): object; submit(): void };
  export function keep<T>(value: T): { value: T; clear(): void };
  export function hold<T>(value: T): readonly [T, (next: T) => void];
  export function contains<T>(items: readonly T[], item: T): boolean;
  export function run<T, R>(data: T, step: (input: T) => R): R;
  export function doneOnly<T extends { done: boolean }>(todos: readonly T[]): number;
  export function doneAndMore<T extends { done: boolean; [key: string]: any }>(todos: readonly T[]): number;
  // papaparse's `unparse({ fields, data })`; Fuse's keys, a string, a path as a list, or an object with a `name` of either.
  export function unparseFields<T>(input: { fields: string[]; data: readonly T[] }): string;
  // @tanstack/react-table's `useReactTable({ data, columns })` where its result is typed without the rows.
  export function columnOf<T>(read: (row: T) => unknown, options: { id: string }): { read: (row: T) => unknown };
  export function useTable<T>(options: { data: readonly T[]; columns?: { read: (row: T) => unknown }[]; onRow?: (row: T) => void; resolver?: (row: T) => Promise<object> }): { count: number };
  export class Finder<T> {
    constructor(list: readonly T[], options?: { keys?: Array<string | string[] | { name: string | string[]; weight?: number; getFn?: (item: T) => string }> });
    search(pattern: string): { item: T; score: number }[];
  }
}
// Classes and interfaces a package hands back around the rows it is given: what their members and methods give back.
declare module 'row-classes' {
  export class Exporter<T> {
    constructor(rows: readonly T[]);
    toCsv(): string;
    download(name: string): void;
  }
  export class Picker<T> {
    constructor(rows: readonly T[]);
    first(): T | undefined;
  }
  export class Holder<T> {
    constructor(rows: readonly T[]);
    readonly rows: readonly T[];
    count(): number;
  }
  export class Printer<T> {
    constructor(row: T);
    line(): string;
  }
  export class Optional<T> {
    constructor(rows: readonly T[]);
    first?(): T;
  }
  export class Maybe<T> {
    constructor(rows: readonly T[]);
    readonly rows?: readonly T[];
  }
  export class Gotten<T> {
    constructor(rows: readonly T[]);
    get first(): T | undefined;
  }
  export interface Feed<T> {
    each(callback: (row: T) => void): void;
    readonly size: number;
  }
  export function feedOf<T>(rows: readonly T[]): Feed<T>;
  export function exportRows<T>(rows: readonly T[]): Exporter<T>;
}
// A list that renders a row component of the app's with the props it is given beside it (react-window 2's `List`): the
// row component's props are the list's own `{ index, style }` and its type parameter, which `rowProps` fills.
declare module 'window-rows' {
  type ForbiddenKeys = 'ariaAttributes' | 'index' | 'style';
  type ExcludeForbiddenKeys<Type> = { [Key in keyof Type]: Key extends ForbiddenKeys ? never : Type[Key] };
  export type ListProps<RowProps extends object> = {
    rowComponent: (props: { ariaAttributes: { role: 'listitem' }; index: number; style: { [key: string]: unknown } } & RowProps) => JSX.Element | null;
    rowCount: number;
    rowHeight: number | ((index: number, cellProps: RowProps) => number);
    rowProps: ExcludeForbiddenKeys<RowProps>;
  };
  declare function ListComponent<RowProps extends object>(props: ListProps<RowProps>): JSX.Element;
  export const List: typeof ListComponent & { displayName: string };
  export type RowComponentProps<RowProps extends object = object> = Parameters<ListProps<RowProps>['rowComponent']>[0];
  // A row component of the package's own: its code is out of sight.
  export function PlainRow(props: RowComponentProps<{ items: readonly unknown[] }>): JSX.Element;
}
// A chart of a package that reads each item of a dataset's data by the keys its `parsing` names (chart.js through
// react-chartjs-2's `Bar`), or by its default keys (`x`, `y`, `r`) where `parsing` leaves one out or is `false`.
declare module 'chart-rows' {
  type DeepPartial<T> = { [P in keyof T]?: T[P] extends object ? DeepPartial<T[P]> : T[P] };
  export interface ParsingOptions { parsing: { [key: string]: string } | false; normalized: boolean }
  export type ChartDataset<TData> = DeepPartial<ParsingOptions & { label: string; classNames: { [key: string]: string } }> & { data: TData };
  export interface ChartData<TData = unknown> { labels?: unknown[]; datasets: ChartDataset<TData>[] }
  export function Bar<TData = unknown>(props: { data: ChartData<TData>; options?: DeepPartial<ParsingOptions> }): JSX.Element;
  export function plot<TData>(config: { data: TData; parsing?: { [key: string]: string } | false; label?: string }): void;
}
// A form component of a package (Formik's): the values it is given, a handler it calls with them, and a render function.
declare module 'form-shell' {
  export function Form<Values>(props: { initialValues: Values; onSubmit: (values: Values) => void | Promise<any>; render?: (values: Values) => JSX.Element; children?: unknown }): JSX.Element;
  export function Field(props: { name: string }): JSX.Element;
}
// immer's `produce` and valtio's snapshots: the data handed back typed by a deep mapped type of it (`Draft<T>`, `Snapshot<T>`).
declare module 'draft-kit' {
  type Primitive = string | number | boolean | bigint | symbol | undefined | null;
  export type Draft<T> = T extends Primitive ? T : T extends object ? { -readonly [K in keyof T]: Draft<T[K]> } : T;
  export type Snapshot<T> = T extends Primitive ? T : T extends object ? { readonly [K in keyof T]: Snapshot<T[K]> } : T;
  export function produce<Base>(base: Base, recipe: (draft: Draft<Base>) => void): Base;
  export function proxy<T extends object>(value: T): T;
  export function useSnapshot<T extends object>(value: T): Snapshot<T>;
  // Not the data deeper: each field made a stream of it, as the fixture of a subscription is typed.
  export type Answer<T> = [T] extends [(args: infer A) => infer R] ? AsyncIterable<R> | ((args: A) => AsyncIterable<R>) : AsyncIterable<T>;
  export type Streams<T> = { [K in keyof T]?: Answer<T[K]> };
}
// react-hook-form's defaults, typed by a deep partial copy of the values; match-sorter's keys, strings and functions of an item.
declare module 'form-defaults' {
  type Objects<T> = T extends object ? T : never;
  type DeepPartial<T> = { [K in keyof T]?: Objects<T[K]> extends never ? T[K] : DeepPartial<T[K]> };
  export function useDefaults<T>(options: { defaultValues?: DeepPartial<T> }): { register(name: string): object };
  export function sortMatches<T>(items: readonly T[], query: string, options: { keys: ReadonlyArray<string | ((item: T) => string)> }): T[];
}
// A package's functions whose rows are typed by a type parameter with a constraint: what the constraint names is read.
declare module 'constrained-package' {
  export function doneOnly<T extends { done: boolean }>(rows: readonly T[]): T[];
  export interface TreeNode { text: string; author?: { name: string; todos?: readonly TreeNode[] } | null }
  export function treeConcrete(rows: readonly TreeNode[]): number;
  export function treeGeneric<T extends { text: string; author?: { name: string; todos?: readonly T[] } | null }>(rows: readonly T[]): number;
  export function namedAndIndexed<T extends { done: boolean; [key: string]: unknown }>(rows: readonly T[]): T[];
  export function intersected<T extends { done: boolean } & { text: string }>(rows: readonly T[]): number;
  export function eitherOf<T extends { done: boolean } | { text: string }>(rows: readonly T[]): number;
  export function maybeDone<T extends { done: boolean } | undefined>(rows: readonly T[]): number;
  export function textOrCall<T extends { text: string } | ((at: number) => number)>(rows: readonly T[]): number;
}
// A package's objects made of the rows they are given, with methods that put more in (`add`, `reset`).
// A package's search object made of rows, whose options name fields of them: keys tied to its type parameter by a union
// member that mentions it (fuse.js 7's shape), and plain strings in options typed by it (minisearch 7's shape).
declare module 'keyed-search' {
  export type KeyObject<T> = { name: string | string[]; weight?: number; getFn?: (item: T) => string };
  export interface KeyedOptions<T> { keys?: Array<KeyObject<T> | string | string[]>; threshold?: number }
  export default class Keyed<T> {
    constructor(docs: ReadonlyArray<T>, options?: KeyedOptions<T>);
    search(pattern: string): { item: T; refIndex: number }[];
    add(doc: T): void;
    setCollection(docs: ReadonlyArray<T>): void;
  }
  export interface IndexOptions<T> { fields: string[]; storeFields?: readonly string[]; stopWords?: string[]; extractField?: (document: T, fieldName: string) => unknown }
  export class FieldIndex<T = any> {
    constructor(options: IndexOptions<T>);
    add(document: T): void;
    addAll(documents: readonly T[]): void;
    search(query: string): { id: unknown; score: number; [key: string]: unknown }[];
  }
  export class ListIndex<T> {
    constructor(documents: readonly T[], options: IndexOptions<T>);
    search(query: string): { id: unknown; score: number; [key: string]: unknown }[];
  }
  // A field named by a plain string in options typed by the rows' type parameter (MUI's `field: string`), in a call.
  export interface PickOptions<T> { field: string; descending?: boolean }
  export function pickBy<T>(rows: readonly T[], options: PickOptions<T>): T[];
  export function pickAll<T>(rows: readonly T[], options: { fields: string[] }): T[];
}
// A package's columns that name a field by a plain string beside labels: one typed plain `string` (`headerName`), one that
// also takes what React renders (`header`), and one rendered by a function (`renderHeader`); and a call's options alike.
declare module 'label-grid' {
  export interface LabelColumn<T> {
    field: string;
    headerName?: string;
    header?: JSX.Element | string | null;
    renderHeader?: () => JSX.Element | string;
    renderCell?: (row: T) => unknown;
    width?: number;
  }
  export function LabelGrid<T>(props: { rows: readonly T[]; columns: readonly LabelColumn<T>[] }): JSX.Element;
  export function sortRows<T>(rows: readonly T[], options: { field: string; label?: string; by?: (row: T) => unknown }): T[];
}
// A package's object that keeps nothing itself, whose methods put rows into a state they are handed and change in place
// (Redux Toolkit's entity adapter in a reducer: `adapter.addOne(state, row)` on the reducer's draft).
declare module 'entity-adapter' {
  export interface EntityState<T> { ids: string[]; entities: Record<string, T> }
  export interface EntityAdapter<T> {
    getInitialState(): EntityState<T>;
    addOne(state: EntityState<T>, entity: T): void;
    selectAll(state: EntityState<T>): T[];
  }
  export function createEntityAdapter<T>(): EntityAdapter<T>;
}
declare module 'box-package' {
  export interface Boxed<T> {
    add(item: T): void; reset(items: readonly T[]): void; first(): T; all(): T[]; size(): number;
    // Ways in that are not a row or a list of them: a getter, a part that is filled itself.
    from(source: () => readonly T[]): void; group(): Boxed<T>; each(visit: (item: T) => void): void;
    // A list of its own, a callback given that list to change, a method it may not have.
    items: T[]; update(edit: (items: T[]) => void): void; addLater?(item: T): void;
  }
  export function createBox<T>(items: readonly T[]): Boxed<T>;
  export function openBox<T>(items: readonly T[]): Promise<Boxed<T>>;
  export function keep<T>(value: T): T;
  export function addAll<T>(box: Boxed<T>, items: readonly T[]): void;
  export class Box<T> { constructor(items: readonly T[]); add(item: T): void; first(): T }
  export class Indexed<T> { constructor(items: readonly T[]); addNamed<U extends T & { text: string }>(item: U): void; first(): T }
  // As Fuse.js's: what a search finds, with the row it found.
  export class Finder<T> { constructor(items: readonly T[]); search(query: string): { item: T; score: number }[]; add(item: T): void }
}
// A test's assertion entry points, each as its package declares it (see `ASSERTION_PACKAGES`), and a package of the same
// shape that is not one.
declare module 'vitest' {
  export interface Assertion<T> { toEqual(expected: unknown): void; toMatchObject(expected: object): void }
  export function expect<T>(actual: T, message?: string): Assertion<T>;
}
declare module '@vitest/expect' {
  export function expect<T>(actual: T, message?: string): { toEqual(expected: unknown): void };
}
declare module 'expect' {
  export interface Matchers<T> { toEqual(expected: unknown): void }
  export function expect<T = unknown>(actual: T): Matchers<T>;
}
declare module '@jest/expect' {
  export function jestExpect<T = unknown>(actual: T): { toEqual(expected: unknown): void };
}
declare module '@jest/globals' {
  export function expect<T = unknown>(actual: T): { toEqual(expected: unknown): void };
}
declare module 'jest' {
  export function expect<T = unknown>(actual: T): { toEqual(expected: unknown): void };
}
declare module 'chai' {
  export interface Assertion { equal(value: unknown): Assertion }
  export function expect(val: any, message?: string): Assertion;
  export const assert: { deepEqual<T>(actual: T, expected: T, message?: string): void };
}
declare module 'assert' {
  export function deepEqual(actual: unknown, expected: unknown, message?: string | Error): void;
  export function deepStrictEqual<T>(actual: unknown, expected: T, message?: string | Error): asserts actual is T;
}
declare module 'assert/strict' {
  export function deepStrictEqual<T>(actual: unknown, expected: T, message?: string | Error): asserts actual is T;
}
declare module 'node:assert' {
  export function deepStrictEqual<T>(actual: unknown, expected: T, message?: string | Error): asserts actual is T;
}
declare module 'node:assert/strict' {
  export function deepStrictEqual<T>(actual: unknown, expected: T, message?: string | Error): asserts actual is T;
}
declare module 'snapshot-kit' {
  export interface Recorder<T> { save(): void }
  export function record<T>(actual: T): Recorder<T>;
  export function keepAny(value: any): void;
}
// A package's functions given the data at a type parameter: some give back the argument's type (`T → T`), some do not.
declare module 'pass-through-package' {
  export function keepObject<T extends object>(value: T): T;
  export function keepRecordAny<T extends Record<string, any>>(value: T): T;
  export function keepRecordUnknown<T extends Record<string, unknown>>(value: T): T;
  export function saveObject<T extends object>(value: T): void;
  export function hashObject<T extends object>(value: T): string;
}
