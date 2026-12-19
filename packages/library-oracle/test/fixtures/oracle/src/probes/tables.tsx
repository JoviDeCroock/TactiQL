import { useMemo, useState } from 'react';
import { createColumnHelper as createColumnHelperV8, flexRender, getCoreRowModel, useReactTable, type ColumnDef } from 'tanstack-table-v8';
import { createColumnHelper, tableFeatures, useTable, type ColumnDef as ColumnDefV9 } from '@tanstack/react-table';
import { DataGrid, type GridColDef } from '@mui/x-data-grid';
import { AgGridReact } from 'ag-grid-react';
import { AllCommunityModule, ModuleRegistry, type ColDef } from 'ag-grid-community';
import { startQuery, type Todo } from '../graphql';
export { __React, __ReactDOM } from './_rt';

ModuleRegistry.registerModules([AllCommunityModule]);

// TanStack Table v8, the README's first example: a column helper at module scope.
const helperV8 = createColumnHelperV8<Todo>();
const helperColumnsV8 = [
  helperV8.accessor('text', { cell: (info) => info.getValue() }),
  helperV8.accessor((row) => row.author?.name, { id: 'author', cell: (info) => <i>{info.getValue()}</i> }),
  helperV8.accessor('done', { cell: (info) => info.renderValue() }),
];
export function V8Helper() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useReactTable({ data: todos as Todo[], columns: helperColumnsV8, getCoreRowModel: getCoreRowModel() });
  return <table><tbody>{table.getRowModel().rows.map((row) => <tr key={row.id}>{row.getVisibleCells().map((cell) => <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}</tr>)}</tbody></table>;
}

// v8 column definitions with accessorKey, a nested key among them.
const keyColumnsV8: ColumnDef<Todo>[] = [
  { accessorKey: 'text', header: 'Text', cell: (info) => info.getValue() },
  { accessorKey: 'author.name', header: 'Author', cell: (info) => info.getValue() },
];
export function V8Key() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useReactTable({ data: todos as Todo[], columns: keyColumnsV8, getCoreRowModel: getCoreRowModel() });
  return <table><tbody>{table.getRowModel().rows.map((row) => <tr key={row.id}>{row.getVisibleCells().map((cell) => <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}</tr>)}</tbody></table>;
}

// v8: a display column reading row.original.
const originalColumnsV8: ColumnDef<Todo>[] = [
  { id: 'tags', header: 'Tags', cell: ({ row }) => row.original.tags.join(', ') },
];
export function V8Original() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useReactTable({ data: todos as Todo[], columns: originalColumnsV8, getCoreRowModel: getCoreRowModel() });
  return <table><tbody>{table.getRowModel().rows.map((row) => <tr key={row.id}>{row.getVisibleCells().map((cell) => <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}</tr>)}</tbody></table>;
}

// v8: columns made in the component, and the rows read by the component itself (row.original).
export function V8InlineRows() {
  const todos = startQuery().todos({ limit: 2 });
  const columns = useMemo<ColumnDef<Todo>[]>(() => [{ accessorKey: 'done', header: 'Done' }], []);
  const table = useReactTable({ data: todos as Todo[], columns, getCoreRowModel: getCoreRowModel() });
  return <ul>{table.getRowModel().rows.map((row) => <li key={row.id}>{row.original.text} {String(row.getValue('done'))}</li>)}</ul>;
}

// TanStack Table v9, the package's getting-started example.
const features = tableFeatures({});
const helper = createColumnHelper<typeof features, Todo>();
const helperColumns = helper.columns([
  helper.accessor('text', { header: 'Text', cell: (info) => info.getValue() }),
  helper.accessor((row) => row.author?.name, { id: 'author', header: 'Author' }),
]);
export function V9Helper() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useTable({ features, columns: helperColumns, data: todos });
  return <table><tbody>{table.getRowModel().rows.map((row) => <tr key={row.id}>{row.getAllCells().map((cell) => <td key={cell.id}><table.FlexRender cell={cell} /></td>)}</tr>)}</tbody></table>;
}

const keyColumns = helper.columns([
  { accessorKey: 'author.name', header: 'Author' },
  { id: 'tags', header: 'Tags', cell: ({ row }) => row.original.tags.join(', ') },
]);
export function V9KeyOriginal() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useTable({ features, columns: keyColumns, data: todos });
  return <table><tbody>{table.getRowModel().rows.map((row) => <tr key={row.id}>{row.getAllCells().map((cell) => <td key={cell.id}><table.FlexRender cell={cell} /></td>)}</tr>)}</tbody></table>;
}

// MUI X Data Grid, the docs' first example: columns by field, one with a valueGetter.
const gridColumns: GridColDef<Todo>[] = [
  { field: 'text', headerName: 'Text', width: 150 },
  { field: 'author', headerName: 'Author', width: 150, valueGetter: (_value, row) => row.author?.name },
];
export function MuiGrid() {
  const todos = startQuery().todos({ limit: 2 });
  return <div style={{ height: 400, width: '100%' }}><DataGrid rows={todos as Todo[]} columns={gridColumns} /></div>;
}

// AG Grid, the docs' first example: column definitions by field in state.
export function AgGrid() {
  const todos = startQuery().todos({ limit: 2 });
  const [colDefs] = useState<ColDef<Todo>[]>([{ field: 'text' }, { field: 'author.name' }, { field: 'done' }]);
  return <div style={{ height: 500 }}><AgGridReact rowData={todos as Todo[]} columnDefs={colDefs} /></div>;
}

// v9: accessorKey in a column array typed by the package's ColumnDef, and in the helper's accessor.
const plainColumns: ColumnDefV9<typeof features, Todo>[] = [{ accessorKey: 'author.name', header: 'Author' }];
export function V9PlainKey() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useTable({ features, columns: plainColumns, data: todos as Todo[] });
  return <table><tbody>{table.getRowModel().rows.map((row) => <tr key={row.id}>{row.getAllCells().map((cell) => <td key={cell.id}><table.FlexRender cell={cell} /></td>)}</tr>)}</tbody></table>;
}
const nestedHelperColumns = helper.columns([helper.accessor('author.name', { header: 'Author' })]);
export function V9HelperNested() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useTable({ features, columns: nestedHelperColumns, data: todos as Todo[] });
  return <table><tbody>{table.getRowModel().rows.map((row) => <tr key={row.id}>{row.getAllCells().map((cell) => <td key={cell.id}><table.FlexRender cell={cell} /></td>)}</tr>)}</tbody></table>;
}

const keyOnlyColumns = helper.columns([{ accessorKey: 'author.name', header: 'Author' }]);
export function V9HelperColumnsKey() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useTable({ features, columns: keyOnlyColumns, data: todos as Todo[] });
  return <table><tbody>{table.getRowModel().rows.map((row) => <tr key={row.id}>{row.getAllCells().map((cell) => <td key={cell.id}><table.FlexRender cell={cell} /></td>)}</tr>)}</tbody></table>;
}
const topKeyColumns = helper.columns([{ accessorKey: 'text', header: 'Text' }, { id: 'tags', cell: ({ row }) => row.original.tags.join(', ') }]);
export function V9HelperColumnsTop() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useTable({ features, columns: topKeyColumns, data: todos as Todo[] });
  return <table><tbody>{table.getRowModel().rows.map((row) => <tr key={row.id}>{row.getAllCells().map((cell) => <td key={cell.id}><table.FlexRender cell={cell} /></td>)}</tr>)}</tbody></table>;
}
