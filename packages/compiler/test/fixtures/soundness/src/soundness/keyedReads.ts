import { startQuery } from '../graphql';

function cell(row: Record<string, unknown>, column: string) {
  return String(row[column]);
}

// The call supplies its field name. The unbounded record annotation below loses it.
export function Rows() {
  const todos = startQuery().todos({ limit: 2 });
  return todos.map((todo) => cell(todo, 'text'));
}

export function Table() {
  const todos = startQuery().todos({ limit: 2 });
  // @ts-expect-error: the generated list is readonly; the record-typed list is the form under test
  const rows: Record<string, unknown>[] = todos;
  return rows.map((row) => String(row['done']));
}
