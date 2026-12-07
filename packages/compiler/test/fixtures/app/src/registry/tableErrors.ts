import { startQuery, type Todo } from '../graphql';
import { addedColumns, changedColumns, todoColumns, type Column } from './columns';

const growing: Column<Todo>[] = [{ title: 'Text', cell: (todo) => todo.text }];
export function addColumn(column: Column<Todo>) {
  growing.push(column);
}

/** A registry something adds to: the functions it holds are not all in sight. */
export function GrowingTable() {
  const todos = startQuery().todos({ limit: 8 });
  return todos.map((todo) => growing.map((column) => column.cell(todo)));
}

function table<Row>(rows: readonly Row[], columns: readonly Column<Row>[]) {
  return rows.map((row) => columns.map((column) => column.cell(row)));
}

/** A registry handed to a generic table, rather than written where it is called. */
export function SharedTable() {
  const todos = startQuery().todos({ limit: 7 });
  return table(todos, todoColumns);
}

/** Registries a third module (`extend.ts`) adds to, or changes the items of. */
export function AddedTable() {
  const todos = startQuery().todos({ limit: 9 });
  return todos.map((todo) => addedColumns.map((column) => column.cell(todo)));
}
export function ChangedTable() {
  const todos = startQuery().todos({ limit: 11 });
  return todos.map((todo) => changedColumns.map((column) => column.cell(todo)));
}

/** This module's registry, which another module imports and adds to. */
export const ownColumns: Column<Todo>[] = [{ title: 'Text', cell: (todo) => todo.text }];
export function OwnTable() {
  const todos = startQuery().todos({ limit: 12 });
  return todos.map((todo) => ownColumns.map((column) => column.cell(todo)));
}
