// Columns written as objects in TanStack Table 9's column helper (`helper.columns([...])`, `helper.group({ columns })`):
// what their keys name and their functions read is the rows'.
import { createColumnHelper, tableFeatures, useTable } from '@tanstack/react-table';
import { startQuery, type Todo } from '../graphql';

const features = tableFeatures({});
const helper = createColumnHelper<typeof features, Todo>();

const nestedKey = helper.columns([{ accessorKey: 'author.name', header: 'Author' }]);
export function NestedKey() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useTable({ features, columns: nestedKey, data: todos });
  return table.getRowModel().rows.length;
}

const keyAndCell = helper.columns([{ accessorKey: 'text', header: 'Text' }, { id: 'tags', cell: ({ row }) => row.original.tags.join(', ') }]);
export function KeyAndCell() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useTable({ features, columns: keyAndCell, data: todos });
  return table.getRowModel().rows.length;
}

const filtered = helper.columns([{ accessorKey: 'done', filterFn: 'includesString' }]);
export function Filtered() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useTable({ features, columns: filtered, data: todos });
  return table.getRowModel().rows.length;
}

const grouped = helper.columns([helper.group({ id: 'group', header: 'Group', columns: [{ accessorKey: 'tags' }] })]);
export function Grouped() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useTable({ features, columns: grouped, data: todos });
  return table.getRowModel().rows.length;
}

// Deeper than the walk takes columns apart: by the type of what is there, and its functions followed all the same.
const deep = helper.columns([helper.group({
  id: 'group',
  columns: helper.columns([{ accessorKey: 'author.name' }, { id: 'done', cell: ({ row }) => String(row.original.done) }]),
})]);
export function Deep() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useTable({ features, columns: deep, data: todos });
  return table.getRowModel().rows.length;
}

const misspelt = helper.columns([{ accessorKey: 'txt', header: 'Text' }]);
export function Misspelt() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useTable({ features, columns: misspelt, data: todos });
  return table.getRowModel().rows.length;
}
