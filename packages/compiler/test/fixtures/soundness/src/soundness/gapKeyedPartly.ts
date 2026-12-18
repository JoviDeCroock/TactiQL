import { startQuery } from '../graphql';

function cell(row: Record<string, unknown>, column: string) {
  return String(row[column]);
}

export function Partly() {
  const todos = startQuery().todos({ limit: 2 });
  return todos.map((todo) => `${todo.text}: ${cell(todo, 'done')}`);
}
