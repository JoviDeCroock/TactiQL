import { startQuery, type Todo } from '../graphql';
import { todoColumns, type Column } from './columns';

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
