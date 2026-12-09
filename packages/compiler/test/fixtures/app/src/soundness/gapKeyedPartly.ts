import { startQuery } from '../graphql';

function cell(row: Record<string, unknown>, column: string) {
  return String(row[column]);
}

// The data read by a key the call gives (cell) while other code reads one of its fields
// (todo.text): done is selected (was: only text, and row['done'] read and not fetched).
export function Partly() {
  const todos = startQuery().todos({ limit: 2 });
  return todos.map((todo) => `${todo.text}: ${cell(todo, 'done')}`);
}
