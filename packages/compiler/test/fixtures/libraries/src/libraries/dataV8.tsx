import { getCoreRowModel, useReactTable, type ColumnDef } from 'tanstack-table-v8';
import { useMemo } from 'react';
import { startQuery, type Todo } from '../graphql';

// TanStack Table 8 types `data` as `TData[]`, and a query's list is readonly: the forms an app writes to hand it over.
const columns: ColumnDef<Todo>[] = [{ accessorKey: 'text', cell: (info) => info.row.original.done }];

export function Spread() {
  const todos = startQuery().todos({ limit: 3 });
  return useReactTable({ data: [...todos], columns, getCoreRowModel: getCoreRowModel() }).getRowModel().rows.length;
}

export function Cast() {
  const todos = startQuery().todos({ limit: 3 });
  return useReactTable({ data: todos as Todo[], columns, getCoreRowModel: getCoreRowModel() }).getRowModel().rows.length;
}

export function MemoSpread() {
  const todos = startQuery().todos({ limit: 3 });
  const data = useMemo(() => [...todos], [todos]);
  return useReactTable({ data, columns, getCoreRowModel: getCoreRowModel() }).getRowModel().rows.length;
}

export function Sliced() {
  const todos = startQuery().todos({ limit: 3 });
  return useReactTable({ data: todos.slice(), columns, getCoreRowModel: getCoreRowModel() }).getRowModel().rows.length;
}

export function Plain() {
  const todos = startQuery().todos({ limit: 3 });
  // @ts-expect-error readonly Todo[] is not Todo[]
  return useReactTable({ data: todos, columns, getCoreRowModel: getCoreRowModel() }).getRowModel().rows.length;
}
