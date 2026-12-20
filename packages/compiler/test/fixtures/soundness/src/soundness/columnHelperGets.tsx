import _, { get } from 'lodash';
import { createColumnHelper as createColumnHelperV8, getCoreRowModel, useReactTable } from 'tanstack-table-v8';
import { startQuery, type Todo } from '../graphql';

// A column helper's function reading the row through lodash's get by a path (QA20a): the row is a parameter nothing
// gives a query's data, so what the path names is not fetched. TACTIQL1001 at the row, naming the path, with plain rows
// that keep it where it is read. Was: nothing said, `todos { __typename }` (a list of keys, `get(row, ['author',
// 'name'])`, was said already: the place a string path is handed to is typed by a type parameter, taken for one that
// reads nothing). TanStack Table v9's helper: the library oracle (tableGets.tsx).
const v8 = createColumnHelperV8<Todo>();
const pathColumns = [v8.accessor((row) => get(row, 'author.name'), { id: 'author' })];
export function HelperGetPath() {
  const table = useReactTable({ data: [...startQuery().todos({ limit: 2 })], columns: pathColumns, getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.map((row) => String(row.getValue('author'))).join(',');
}

const underscoreColumns = [v8.accessor((row) => _.get(row, 'author.name'), { id: 'author' })];
export function HelperUnderscoreGetPath() {
  const table = useReactTable({ data: [...startQuery().todos({ limit: 2 })], columns: underscoreColumns, getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.map((row) => String(row.getValue('author'))).join(',');
}

const keysColumns = [v8.accessor((row) => get(row, ['author', 'name']), { id: 'author' })];
export function HelperGetKeys() {
  const table = useReactTable({ data: [...startQuery().todos({ limit: 2 })], columns: keysColumns, getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.map((row) => String(row.getValue('author'))).join(',');
}
