import { filter, find, get, groupBy, orderBy, sortBy } from 'lodash';
import { getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
import { startQuery, type Todo } from '../graphql';

// Schema data handed to a library typed by a type parameter: what the same call names in terms of it is what the
// library reads. A string at a key position (lodash's shorthand, TanStack's accessorKey, `get`'s path) names a field,
// an object literal of lodash's `PartialShallow<T>` its keys, a tuple its first element.
export function Sorted() {
  const todos = startQuery().todos({ limit: 2 });
  return sortBy(todos, 'text').map((todo) => todo.id);
}

export function SortedByCallback() {
  const todos = startQuery().todos({ limit: 2 });
  return sortBy(todos, (todo) => todo.done).map((todo) => todo.id);
}

export function Ordered() {
  const todos = startQuery().todos({ limit: 2 });
  return orderBy(todos, ['done', 'text'], ['asc', 'desc']).map((todo) => todo.id);
}

export function Matched() {
  const todos = startQuery().todos({ limit: 2 });
  return [filter(todos, { done: true }).length, find(todos, ['text', 'todo 1'])?.id];
}

export function Grouped() {
  const todos = startQuery().todos({ limit: 2 });
  return Object.keys(groupBy(todos, 'done')).concat(todos.map((todo) => todo.id));
}

export function Got() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, get(todo, 'author.name'), get(todo, ['done'])];
}

const field: 'text' | 'done' = Math.random() > 1 ? 'text' : 'done';

export function SortedByUnion() {
  const todos = startQuery().todos({ limit: 2 });
  return sortBy(todos, field).map((todo) => todo.id);
}

const columns: ColumnDef<Todo>[] = [{ id: 'title', accessorKey: 'text', header: 'Title' }];

export function Table() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useReactTable({ data: [...todos], columns, getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.map((row) => row.id);
}
