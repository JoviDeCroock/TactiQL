import { startQuery } from '../graphql';

function cell(row: Record<string, unknown>, column: string) {
  return String(row[column]);
}

// The data read by any key: which fields is written nowhere, so nothing selects them.
export function Rows() {
  const todos = startQuery().todos({ limit: 2 });
  return todos.map((todo) => cell(todo, 'text'));
}

export function Table() {
  const todos = startQuery().todos({ limit: 2 });
  const rows: Record<string, unknown>[] = todos;
  return rows.map((row) => String(row['done']));
}
