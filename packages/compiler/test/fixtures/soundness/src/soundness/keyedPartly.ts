import { startQuery } from '../graphql';

function cell(row: Record<string, unknown>, column: string) {
  return String(row[column]);
}
function doneOf(row: Record<string, unknown>) {
  return `${String(row['done'])}/${String(row.id)}`;
}

// The data read by keys the code names, while other code reads another of its fields (gapKeyedPartly.ts's neighbours).
export function KeyOfUnion(column: 'done' | 'id') {
  const todos = startQuery().todos({ limit: 2 });
  // @ts-expect-error: the generated Todo is an interface, which TypeScript does not let stand for an index signature; the record-typed parameter is the form under test
  return todos.map((todo) => `${todo.text}: ${cell(todo, column)}`);
}
export function KeysWritten() {
  const todos = startQuery().todos({ limit: 2 });
  // @ts-expect-error: the generated Todo is an interface, which TypeScript does not let stand for an index signature; the record-typed parameter is the form under test
  return todos.map((todo) => `${todo.text}: ${doneOf(todo)}`);
}
export function KeyOnly() {
  const todos = startQuery().todos({ limit: 2 });
  // @ts-expect-error: the generated Todo is an interface, which TypeScript does not let stand for an index signature; the record-typed parameter is the form under test
  return todos.map((todo) => cell(todo, 'done'));
}
