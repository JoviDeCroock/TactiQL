import { createColumnHelper, getCoreRowModel, useReactTable, type ColumnDef } from 'tanstack-table-v8';
import { startQuery, type Todo } from '../graphql';

const column = createColumnHelper<Todo>();

const headed: ColumnDef<Todo>[] = [{ id: 'h', header: (ctx) => ctx.table.getRowModel().rows.map((row) => row.original.text).join() }];
export function Header() {
  const todos = startQuery().todos({ limit: 3 });
  return useReactTable({ data: [...todos], columns: headed, getCoreRowModel: getCoreRowModel() }).getRowModel().rows.length;
}

const footed: ColumnDef<Todo>[] = [{ id: 'f', footer: ({ table }) => table.getRowModel().rows.filter((row) => row.original.done).length }];
export function Footer() {
  const todos = startQuery().todos({ limit: 3 });
  return useReactTable({ data: [...todos], columns: footed, getCoreRowModel: getCoreRowModel() }).getRowModel().rows.length;
}

const valued: ColumnDef<Todo>[] = [{ accessorKey: 'text', cell: (info) => String(info.getValue()) }];
export function ValueOfKey() {
  const todos = startQuery().todos({ limit: 3 });
  return useReactTable({ data: [...todos], columns: valued, getCoreRowModel: getCoreRowModel() }).getRowModel().rows.length;
}

const objectValued = [column.accessor('author', { cell: (info) => info.getValue()?.name })];
export function ObjectValue() {
  const todos = startQuery().todos({ limit: 3 });
  return useReactTable({ data: [...todos], columns: objectValued, getCoreRowModel: getCoreRowModel() }).getRowModel().rows.length;
}

const byString: ColumnDef<Todo>[] = [{ accessorKey: 'done' }, { id: 'label', cell: ({ row }) => String(row.getValue('done')) }];
export function RowValueByString() {
  const todos = startQuery().todos({ limit: 3 });
  return useReactTable({ data: [...todos], columns: byString, getCoreRowModel: getCoreRowModel() }).getRowModel().rows.length;
}

const displayed = [column.display({ id: 'actions', cell: ({ row }) => row.original.done })];
export function Display() {
  const todos = startQuery().todos({ limit: 3 });
  return useReactTable({ data: [...todos], columns: displayed, getCoreRowModel: getCoreRowModel() }).getRowModel().rows.length;
}

const withMeta: ColumnDef<Todo>[] = [{ id: 'm', meta: { read: (todo: Todo) => todo.text } }];
export function Meta() {
  const todos = startQuery().todos({ limit: 3 });
  return useReactTable({ data: [...todos], columns: withMeta, getCoreRowModel: getCoreRowModel() }).getRowModel().rows.length;
}

const filtered: ColumnDef<Todo>[] = [{ id: 'done', filterFn: (row, _id, value) => row.original.done === value }];
export function FilterFn() {
  const todos = startQuery().todos({ limit: 3 });
  return useReactTable({ data: [...todos], columns: filtered, getCoreRowModel: getCoreRowModel() }).getRowModel().rows.length;
}

const sorted: ColumnDef<Todo>[] = [{ id: 'text', sortingFn: (a, b) => a.original.text.localeCompare(b.original.text) }];
export function SortingFn() {
  const todos = startQuery().todos({ limit: 3 });
  return useReactTable({ data: [...todos], columns: sorted, getCoreRowModel: getCoreRowModel() }).getRowModel().rows.length;
}

export function RowId() {
  const todos = startQuery().todos({ limit: 3 });
  return useReactTable({ data: [...todos], columns: [], getCoreRowModel: getCoreRowModel(), getRowId: (row) => row.id }).getRowModel().rows.length;
}

export function SubRows() {
  const todos = startQuery().todos({ limit: 3 });
  return useReactTable({ data: [...todos], columns: [], getCoreRowModel: getCoreRowModel(), getSubRows: (row) => row.author?.todos as Todo[] | undefined }).getRowModel().rows.length;
}
