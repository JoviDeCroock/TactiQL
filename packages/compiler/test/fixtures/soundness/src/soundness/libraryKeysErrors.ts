import { sortBy } from 'lodash';
import { getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
import { track, store } from 'any-chart';
import { startQuery, type Todo } from '../graphql';
import { todoColumns } from './libraryColumns';

// A field named by a string not known until the program runs, and data handed to a library typed to read any field
// (`unknown`, an index signature): each refused, naming what to hand it.
export function SortedByString(key: string) {
  const todos = startQuery().todos({ limit: 2 });
  return sortBy(todos, key).map((todo) => todo.id);
}

export function Tracked() {
  const todo = startQuery().todo({ id: '1' })!;
  track(todo);
  return todo.id;
}

export function Stored(todo: Todo) {
  store('todo', todo);
  return todo.id;
}

export function TrackedInObject() {
  const todo = startQuery().todo({ id: '1' })!;
  track({ todo });
  return todo.id;
}

// Columns handed in: their accessorKey is a string not known until the program runs, and their functions are not seen.
export function TableOfColumns(columns: ColumnDef<Todo>[]) {
  const todos = startQuery().todos({ limit: 2 });
  const table = useReactTable({ data: [...todos], columns, getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.map((row) => row.id);
}

// Columns of another module: its const is followed (done is selected), and the functions an item of another module's
// list may hold (`cell`) are not, which TACTIQL1055 says.
export function TableImported() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useReactTable({ data: [...todos], columns: todoColumns, getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.map((row) => row.id);
}

// An object holding the data, kept in a const and handed on: the library may read any field of what it holds.
export function TrackedHolder() {
  const todo = startQuery().todo({ id: '1' })!;
  const payload = { todo, at: 1 };
  track(payload);
  return todo.id;
}

// Columns some code adds to: what they hold is not all in their literal, so their keys are read by type.
const growing: ColumnDef<Todo>[] = [{ accessorKey: 'text' }];
export function addColumn(key: string) {
  growing.push({ accessorKey: key });
}

export function TableGrowing() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useReactTable({ data: [...todos], columns: growing, getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.map((row) => row.id);
}
