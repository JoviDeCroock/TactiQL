import { createColumnHelper, getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
import { map } from 'lodash';
import { useMemo } from 'react';
import { startQuery, type Todo } from '../graphql';

// Columns the code makes, handed to the table beside the data: what each names (`accessorKey`, a helper's key) or
// reads (`accessorFn`) of a row is selected on the data, and the columns hold no data themselves.

const doneColumns: ColumnDef<Todo>[] = [{ id: 'done', accessorFn: (todo) => todo.done }];

// A column's function in a `const`: the table calls it with the rows.
export function FnColumn() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useReactTable({ data: [...todos], columns: doneColumns, getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.length;
}

// Columns of the module beside the data, and a callback of the table given a row.
export function ModuleColumnsRowId() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useReactTable({ data: [...todos], columns: doneColumns, getCoreRowModel: getCoreRowModel(), getRowId: (todo) => todo.author?.name ?? '' });
  return table.getRowModel().rows.length;
}

// Written in the call, and a path through a nested object.
export function InlineFnColumn() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useReactTable({
    data: [...todos],
    columns: [{ id: 'author', accessorFn: (todo) => todo.author?.name }],
    getCoreRowModel: getCoreRowModel(),
  });
  return table.getRowModel().rows.length;
}

// Columns made in `useMemo`, a key and a function.
export function MemoColumns() {
  const todos = startQuery().todos({ limit: 3 });
  const columns = useMemo<ColumnDef<Todo>[]>(() => [{ accessorKey: 'text' }, { id: 'done', accessorFn: (todo) => todo.done }], []);
  const table = useReactTable({ data: [...todos], columns, getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.length;
}

const helper = createColumnHelper<Todo>();
const keyColumns = [helper.accessor('text', { header: 'Text' }), helper.accessor('done')];

// A column helper's calls by key: the keys are selected, and the columns are no data handed on.
export function HelperKeys() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useReactTable({ data: [...todos], columns: keyColumns, getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.length;
}

// lodash's `map` by a dotted path: its type takes any string, and the path names fields of the data.
export function MappedPath() {
  const todos = startQuery().todos({ limit: 3 });
  return map(todos, 'author.name').join();
}
