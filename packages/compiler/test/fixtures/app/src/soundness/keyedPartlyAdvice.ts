import { startQuery } from '../graphql';

function cell(row: Record<string, unknown>, column: string) {
  return String(row[column]);
}

// What the errors of keyedPartlyErrors.ts advise: send the fields meant.
export function KeyUnknownSent(column: string) {
  const todos = startQuery().todos({ limit: 2 });
  return todos.map((todo) => `${todo.text}: ${cell({ done: todo.done, id: todo.id }, column)}`);
}
