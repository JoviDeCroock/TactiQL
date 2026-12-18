import { startQuery } from '../graphql';

function cell(row: Record<string, unknown>, column: string) {
  return String(row[column]);
}

// The call supplies its field name. The unbounded record annotation below loses it.
export function Rows() {
  const todos = startQuery().todos({ limit: 2 });
  // @ts-expect-error: the generated Todo is an interface, which TypeScript does not let stand for an index signature; the record-typed parameter is the form under test
  return todos.map((todo) => cell(todo, 'text'));
}

export function Table() {
  const todos = startQuery().todos({ limit: 2 });
  // @ts-expect-error: the generated list is readonly and its Todo an interface; the record-typed list is the form under test
  const rows: Record<string, unknown>[] = todos;
  return rows.map((row) => String(row['done']));
}
