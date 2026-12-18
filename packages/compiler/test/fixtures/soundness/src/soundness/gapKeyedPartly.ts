import { startQuery } from '../graphql';

function cell(row: Record<string, unknown>, column: string) {
  return String(row[column]);
}

export function Partly() {
  const todos = startQuery().todos({ limit: 2 });
  // @ts-expect-error: generated types are interfaces: no implicit index signature; the record-typed parameter is the form under test
  return todos.map((todo) => `${todo.text}: ${cell(todo, 'done')}`);
}
