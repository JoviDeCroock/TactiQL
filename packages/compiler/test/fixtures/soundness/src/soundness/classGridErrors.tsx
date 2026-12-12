import { getCoreRowModel, useReactTable } from '@tanstack/react-table';
import { FunctionGrid, Grid, type ColDef } from 'class-grid';
import { startQuery, type Todo } from '../graphql';
import { OtherArrow, OtherCell, otherText } from './classGridCells';
import { untypedColumns } from './classGridColumns';

// Columns of a grid the compiler cannot follow are said, never left out (classGrid.tsx has the ones it follows).

// A renderer typed `any` by the library whose parameter does not carry the row: TACTIQL1352 at the function.
export function Untyped() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid<Todo> rowData={[...todos]} columnDefs={[{ headerName: 'Done', cellRenderer: (params: { data: { done: boolean } }) => String(params.data.done) }]} />;
}
export function UntypedFn() {
  const todos = startQuery().todos({ limit: 3 });
  return <FunctionGrid<Todo> rowData={[...todos]} columnDefs={[{ headerName: 'Done', cellRenderer: (params: any) => String(params.data.done) }]} />;
}

// A component as the renderer whose props do not name the row: the same.
function PlainCell(props: { value: unknown }) {
  return <b>{String(props.value)}</b>;
}
export function PlainRendered() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid<Todo> rowData={[...todos]} columnDefs={[{ headerName: 'Value', cellRenderer: PlainCell }]} />;
}

// Columns given as a prop: what their functions read is not followed from here, TACTIQL1055 at the value.
function Table({ todos, columns }: { todos: readonly Todo[]; columns: ColDef<Todo>[] }) {
  return <Grid<Todo> rowData={[...todos]} columnDefs={columns} />;
}
export function Given() {
  const todos = startQuery().todos({ limit: 3 });
  return <Table todos={todos} columns={[{ headerName: 'Text', valueGetter: (params) => params.data?.text }]} />;
}
function TableFn({ todos, columns }: { todos: readonly Todo[]; columns: ColDef<Todo>[] }) {
  return <FunctionGrid<Todo> rowData={[...todos]} columnDefs={columns} />;
}
export function GivenFn() {
  const todos = startQuery().todos({ limit: 3 });
  return <TableFn todos={todos} columns={[{ headerName: 'Text', valueGetter: (params) => params.data?.text }]} />;
}

// A renderer in a const of the module whose props do not name the row: TACTIQL1352 where it is given.
const PlainArrow = (props: { value: unknown }) => <b>{String(props.value)}</b>;
export function PlainArrowRendered() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid<Todo> rowData={[...todos]} columnDefs={[{ headerName: 'Value', cellRenderer: PlainArrow }]} />;
}

// A renderer of another module, declared or in a const, and a TanStack cell of another module: TACTIQL1055 at the name.
// Was: silent, nothing selected for what they read of a row.
export function OtherRendered() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid<Todo> rowData={[...todos]} columnDefs={[{ headerName: 'Text', cellRenderer: OtherCell }]} />;
}
export function OtherArrowRendered() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid<Todo> rowData={[...todos]} columnDefs={[{ headerName: 'Done', cellRenderer: OtherArrow }]} />;
}
export function OtherTableCell() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useReactTable({ data: [...todos], columns: [{ accessorKey: 'id', cell: otherText }], getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.map((row) => row.id);
}

// A renderer typed any in another module's list: TACTIQL1055 at the name that hands the list (was: silent).
export function ImportedUntyped() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid<Todo> rowData={[...todos]} columnDefs={untypedColumns} />;
}
