import { sortBy } from 'lodash';
import { getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
import { FunctionGrid, Grid, type ColDef } from 'class-grid';
import { startQuery, type Todo } from '../graphql';

// Rows and columns handed to a library's element in a spread (`{...props}`) are walked as if written as props, for a
// class component (`Grid`, as AG Grid's) and a function component (`...Fn`) alike. Was: nothing selected and nothing
// said; a spread attribute was left to the callee, and a library's callee is not followed.

// A const of this module holding the rows.
export function Held() {
  const todos = startQuery().todos({ limit: 3 });
  const props = { rowData: [...todos] };
  return <Grid<Todo> columnDefs={[{ field: 'text' }]} {...props} />;
}
export function HeldFn() {
  const todos = startQuery().todos({ limit: 3 });
  const props = { rowData: [...todos] };
  return <FunctionGrid<Todo> columnDefs={[{ field: 'text' }]} {...props} />;
}

// An object written in place, holding both the rows and the columns.
export function Literal() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid<Todo> {...{ rowData: [...todos], columnDefs: [{ field: 'done' }] }} />;
}
export function LiteralFn() {
  const todos = startQuery().todos({ limit: 3 });
  return <FunctionGrid<Todo> {...{ rowData: [...todos], columnDefs: [{ field: 'done' }] }} />;
}

// The columns in a spread, the rows written as a prop.
export function Columns() {
  const todos = startQuery().todos({ limit: 3 });
  const options = { columnDefs: [{ field: 'text' as const }] };
  return <Grid<Todo> rowData={[...todos]} {...options} />;
}
export function ColumnsFn() {
  const todos = startQuery().todos({ limit: 3 });
  const options = { columnDefs: [{ field: 'text' as const }] };
  return <FunctionGrid<Todo> rowData={[...todos]} {...options} />;
}

// A prop written after a spread wins over the spread's, and a spread after a prop wins over the prop: the rows the grid
// is given (`todos`) select its columns' fields, the rows it is not (`other`) select nothing of them.
export function LaterProp() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 5 });
  return <Grid<Todo> columnDefs={[{ field: 'text' }]} {...{ rowData: [...other] }} rowData={[...todos]} />;
}
export function LaterPropFn() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 5 });
  return <FunctionGrid<Todo> columnDefs={[{ field: 'text' }]} {...{ rowData: [...other] }} rowData={[...todos]} />;
}
export function LaterSpread() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 5 });
  // @ts-expect-error: `rowData` twice, on purpose: the later one wins
  return <Grid<Todo> columnDefs={[{ field: 'done' }]} rowData={[...other]} {...{ rowData: [...todos] }} />;
}
export function LaterSpreadFn() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 5 });
  // @ts-expect-error: `rowData` twice, on purpose: the later one wins
  return <FunctionGrid<Todo> columnDefs={[{ field: 'done' }]} rowData={[...other]} {...{ rowData: [...todos] }} />;
}

// A component's parameter's rest (`{ title, ...rest }`) holding the rows its caller gives.
function Rest({ title, ...rest }: { title: string; rowData: Todo[] }) {
  return <><h2>{title}</h2><Grid<Todo> columnDefs={[{ field: 'text', headerName: 'Todos' }]} {...rest} /></>;
}
export function RestUser() {
  const todos = startQuery().todos({ limit: 3 });
  return <Rest title="Todos" rowData={[...todos]} />;
}
function RestFn({ title, ...rest }: { title: string; rowData: Todo[] }) {
  return <><h2>{title}</h2><FunctionGrid<Todo> columnDefs={[{ field: 'text', headerName: 'Todos' }]} {...rest} /></>;
}
export function RestFnUser() {
  const todos = startQuery().todos({ limit: 3 });
  return <RestFn title="Todos" rowData={[...todos]} />;
}

// A library call's spread arguments: an object spread in its options, and a tuple spread as its arguments.
const textColumns: ColumnDef<Todo>[] = [{ accessorKey: 'text' }];
export function Options() {
  const todos = startQuery().todos({ limit: 3 });
  const options = { data: [...todos] };
  const table = useReactTable({ ...options, columns: textColumns, getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.length;
}
// Options spread from a parameter, its callers' rows.
function useTodoTable(options: { data: Todo[] }) {
  return useReactTable({ ...options, columns: textColumns, getCoreRowModel: getCoreRowModel() });
}
export function OptionsUser() {
  const todos = startQuery().todos({ limit: 3 });
  return useTodoTable({ data: [...todos] }).getRowModel().rows.length;
}
export function Args() {
  const todos = startQuery().todos({ limit: 3 });
  const args = [todos, 'done'] as const;
  return sortBy(...args).length;
}
