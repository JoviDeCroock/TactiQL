import { startQuery, type Todo } from '../graphql';
import { todoColumns, type Column } from './columns';

/** Each row through every column of the other module's registry. */
export function RegistryTable() {
  const todos = startQuery().todos({ limit: 10 });
  return todos.map((todo) => todoColumns.map((column) => column.cell(todo)));
}

const local: readonly Column<Todo>[] = [
  { title: 'Done', cell: (todo) => String(todo.done) },
  { title: 'Comments', cell: (todo) => String(todo.comments({ first: 1 }).length) },
];

/** This module's registry, in a `for...of`. */
export function LocalTable() {
  const rows: string[][] = [];
  for (const todo of startQuery().todos({ limit: 6 })) {
    const row: string[] = [];
    for (const column of local) row.push(column.cell(todo));
    rows.push(row);
  }
  return rows;
}

/** A generic table: what reads the rows is the columns the caller writes out where it calls it. */
function table<Row>(rows: readonly Row[], columns: readonly Column<Row>[]) {
  return rows.map((row) => columns.map((column) => column.cell(row)));
}

export function InlineTable() {
  const todos = startQuery().todos({ limit: 5 });
  return table(todos, [{ title: 'Tags', cell: (todo) => todo.tags.join(', ') }]);
}

const typed: Column<Todo>[] = [{ title: 'Text', cell: (todo) => todo.text }];

/** This module's registry, typed with the generic column type, handed to the generic table. */
export function TypedTable() {
  return table(startQuery().todos({ limit: 4 }), typed);
}
