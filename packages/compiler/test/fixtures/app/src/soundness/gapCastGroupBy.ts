import { startQuery } from '../graphql';

// KNOWN GAP (soundness.test.ts, it.fails): the data cast to never on its way into a library
// call. Object.groupBy's result is typed by where it is written, but the cast cuts the data
// off: only the key fields are selected, todo.text is read and not fetched, and nothing is
// reported.
export function GroupByNever() {
  const todos = startQuery().todos({ limit: 2 });
  const byDone: Partial<Record<string, { text: string }[]>> = Object.groupBy(todos as never, () => 'all');
  return Object.values(byDone).flatMap((group) => group!.map((todo) => todo.text));
}
