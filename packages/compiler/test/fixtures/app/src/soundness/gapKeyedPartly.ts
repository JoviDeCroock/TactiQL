import { startQuery } from '../graphql';

function cell(row: Record<string, unknown>, column: string) {
  return String(row[column]);
}

// KNOWN GAP (soundness.test.ts, it.fails): the data read by any key (cell) while other code
// reads one of its fields (todo.text). keyedReads.ts is NOGQL1096 because nothing selects a
// field; here text is selected, so nothing is reported, and row['done'] is read and not
// fetched.
export function Partly() {
  const todos = startQuery().todos({ limit: 2 });
  return todos.map((todo) => `${todo.text}: ${cell(todo, 'done')}`);
}
