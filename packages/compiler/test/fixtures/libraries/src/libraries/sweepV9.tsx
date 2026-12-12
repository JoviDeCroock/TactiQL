import { columnFilteringFeature, createColumnHelper, rowSortingFeature, tableFeatures, useTable, type ColumnDef } from '@tanstack/react-table';

const features = tableFeatures({ columnFilteringFeature, rowSortingFeature });
import { startQuery, type Todo } from '../graphql';

const column = createColumnHelper<typeof features, Todo>();

const headed: ColumnDef<typeof features, Todo>[] = [{ id: 'h', header: (ctx) => ctx.table.getRowModel().rows.map((row) => row.original.text).join() }];
export function Header() {
  const todos = startQuery().todos({ limit: 3 });
  return useTable({ features, data: todos, columns: headed }).getRowModel().rows.length;
}

const footed: ColumnDef<typeof features, Todo>[] = [{ id: 'f', footer: ({ table }) => table.getRowModel().rows.filter((row) => row.original.done).length }];
export function Footer() {
  const todos = startQuery().todos({ limit: 3 });
  return useTable({ features, data: todos, columns: footed }).getRowModel().rows.length;
}

const valued: ColumnDef<typeof features, Todo>[] = [{ accessorKey: 'text', cell: (info) => String(info.getValue()) }];
export function ValueOfKey() {
  const todos = startQuery().todos({ limit: 3 });
  return useTable({ features, data: todos, columns: valued }).getRowModel().rows.length;
}

const objectValued = column.columns([column.accessor('author', { cell: (info) => info.getValue()?.name })]);
export function ObjectValue() {
  const todos = startQuery().todos({ limit: 3 });
  return useTable({ features, data: todos, columns: objectValued }).getRowModel().rows.length;
}

const byString: ColumnDef<typeof features, Todo>[] = [{ accessorKey: 'done' }, { id: 'label', cell: ({ row }) => String(row.getValue('done')) }];
export function RowValueByString() {
  const todos = startQuery().todos({ limit: 3 });
  return useTable({ features, data: todos, columns: byString }).getRowModel().rows.length;
}

const displayed = [column.display({ id: 'actions', cell: ({ row }) => row.original.done })];
export function Display() {
  const todos = startQuery().todos({ limit: 3 });
  return useTable({ features, data: todos, columns: displayed }).getRowModel().rows.length;
}

const withMeta: ColumnDef<typeof features, Todo>[] = [{ id: 'm', meta: { read: (todo: Todo) => todo.text } }];
export function Meta() {
  const todos = startQuery().todos({ limit: 3 });
  return useTable({ features, data: todos, columns: withMeta }).getRowModel().rows.length;
}

const filtered: ColumnDef<typeof features, Todo>[] = [{ id: 'done', filterFn: (row, _id, value) => row.original.done === value }];
export function FilterFn() {
  const todos = startQuery().todos({ limit: 3 });
  return useTable({ features, data: todos, columns: filtered }).getRowModel().rows.length;
}

const sorted: ColumnDef<typeof features, Todo>[] = [{ id: 'text', sortFn: (a, b) => a.original.text.localeCompare(b.original.text) }];
export function SortingFn() {
  const todos = startQuery().todos({ limit: 3 });
  return useTable({ features, data: todos, columns: sorted }).getRowModel().rows.length;
}

export function RowId() {
  const todos = startQuery().todos({ limit: 3 });
  return useTable({ features, data: todos, columns: [], getRowId: (row) => row.id }).getRowModel().rows.length;
}

export function SubRows() {
  const todos = startQuery().todos({ limit: 3 });
  return useTable({ features, data: todos, columns: [], getSubRows: (row) => row.author?.todos }).getRowModel().rows.length;
}
