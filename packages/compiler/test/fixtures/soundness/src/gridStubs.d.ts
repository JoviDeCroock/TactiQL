// Grids declared as their packages declare them: a `const` without a value typed by a generic call signature, columns
// that name a field by a string and hold functions the grid calls with the rows.

// Shaped like antd 5's Table: `dataIndex` an alias over the row type, `render`, `onCell` and a function `title` of it,
// object members that do not mention it (`style`), and nested columns.
declare module 'antd-like' {
  type DataIndex<T> = keyof T | readonly (string | number)[] | (string & {});
  interface ColumnTitleProps<T> { sortColumn?: ColumnType<T> }
  export interface ColumnType<T> {
    title?: string | ((props: ColumnTitleProps<T>) => unknown);
    dataIndex?: DataIndex<T>;
    key?: string | number;
    width?: number;
    style?: { color?: string; width?: number; margin?: string };
    render?: (value: any, record: T, index: number) => unknown;
    onCell?: (record: T, index?: number) => { className?: string };
    sorter?: boolean | ((a: T, b: T) => number);
    children?: ColumnType<T>[];
  }
  export type ColumnsType<T> = ColumnType<T>[];
  export const Table: <RecordType extends object = any>(props: { dataSource?: readonly RecordType[]; columns?: ColumnsType<RecordType>; rowKey?: string }) => React.JSX.Element;
}

// Shaped like MUI X's DataGrid: `field` a plain string.
declare module 'mui-like' {
  export interface GridColDef<R = any> {
    field: string;
    headerName?: string;
    width?: number;
    renderCell?: (params: { row: R; value: unknown }) => unknown;
  }
  export const DataGrid: <R extends object = any>(props: { rows: readonly R[]; columns: readonly GridColDef<R>[] }) => React.JSX.Element;
}

// A table drawn by a call: its column type holds functions the library calls with the rows, typed in place.
declare module 'table-call' {
  export interface Column<T> {
    title?: string;
    width?: number;
    cell?: (row: T) => unknown;
    children?: Column<T>[];
  }
  export function renderTable<T>(options: { rows: readonly T[]; columns: readonly Column<T>[] }): string;
  export function columnsOf<T>(): Column<T>[];
}
