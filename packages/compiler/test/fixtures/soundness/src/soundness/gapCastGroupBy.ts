import { startQuery } from '../graphql';

// The data cast to never on its way into a library call: Object.groupBy's result is typed by
// where it is written, and the cast cuts the data off from it (was: only the key fields
// selected, todo.text read and not fetched, nothing reported). TACTIQL1160 at the cast.
export function GroupByNever() {
  const todos = startQuery().todos({ limit: 2 });
  const byDone: Partial<Record<string, { text: string }[]>> = Object.groupBy(todos as never, () => 'all');
  return Object.values(byDone).flatMap((group) => group!.map((todo) => todo.text));
}
