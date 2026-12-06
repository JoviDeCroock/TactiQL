import { startQuery, type Todo } from '../graphql';

// Callbacks held in the items of a list: what they read is selected where they are called.
interface Column {
  header: string;
  cell: (row: Todo) => unknown;
}

function table(rows: readonly Todo[], columns: readonly Column[]) {
  return rows.map((row) => columns.map((column) => column.cell(row)));
}

export function Inline() {
  const todos = startQuery().todos({ limit: 2 });
  return table(todos, [
    { header: 'Text', cell: (todo) => todo.text },
    { header: 'Author', cell: (todo) => todo.author?.name },
  ]);
}

const DONE: Column = { header: 'Done', cell: (todo) => todo.done };

export function Named() {
  const todos = startQuery().todos({ limit: 1 });
  const columns: Column[] = [DONE, { header: 'Comments', cell: (todo) => todo.comments({ first: 1 }).length }];
  return table(todos, columns);
}
