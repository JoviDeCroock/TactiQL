import { startQuery } from '../graphql';

function cell(row: Record<string, unknown>, column: string) {
  return String(row[column]);
}
function every(row: Record<string, unknown>) {
  return Object.keys(row).map((key) => String(row[key])).join(',');
}

// A key no call tells, or every key: an error, whatever else reads the data.
export function KeyUnknown(column: string) {
  const todos = startQuery().todos({ limit: 2 });
  // @ts-expect-error: the generated Todo is an interface, which TypeScript does not let stand for an index signature; the record-typed parameter is the form under test
  return todos.map((todo) => `${todo.text}: ${cell(todo, column)}`);
}
export function EveryKey() {
  const todos = startQuery().todos({ limit: 2 });
  // @ts-expect-error: the generated Todo is an interface, which TypeScript does not let stand for an index signature; the record-typed parameter is the form under test
  return todos.map((todo) => `${todo.text}: ${every(todo)}`);
}
