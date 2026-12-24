import { useState } from 'react';
import { flexRender, getCoreRowModel, getFilteredRowModel, getSortedRowModel, useReactTable, type ColumnDef, type ColumnFiltersState, type SortingState } from 'tanstack-table-v8';
import { startQuery, type Todo } from '../graphql';
export { __React, __ReactDOM } from './_rt';

// The table's own state kept by the component, as TanStack Table's sorting and filter examples do: its `id` is a column's.
const columns: ColumnDef<Todo>[] = [
  { accessorKey: 'text', header: 'Text' },
  { accessorKey: 'author.name', header: 'Author' },
];
export function SortState() {
  const todos = startQuery().todos({ limit: 2 });
  const [sorting, setSorting] = useState<SortingState>([]);
  const table = useReactTable({ data: todos as Todo[], columns, state: { sorting }, onSortingChange: setSorting, getCoreRowModel: getCoreRowModel(), getSortedRowModel: getSortedRowModel() });
  return <table><tbody>{table.getRowModel().rows.map((row) => <tr key={row.id}>{row.getVisibleCells().map((cell) => <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}</tr>)}</tbody></table>;
}
export function FilterState() {
  const todos = startQuery().todos({ limit: 2 });
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const table = useReactTable({ data: todos as Todo[], columns, state: { columnFilters }, onColumnFiltersChange: setColumnFilters, getCoreRowModel: getCoreRowModel(), getFilteredRowModel: getFilteredRowModel() });
  return <table><tbody>{table.getRowModel().rows.map((row) => <tr key={row.id}>{row.getVisibleCells().map((cell) => <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}</tr>)}</tbody></table>;
}
