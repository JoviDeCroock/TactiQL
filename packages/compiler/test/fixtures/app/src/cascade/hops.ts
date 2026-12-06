import { startQuery, type Todo } from '../graphql';

declare function bucket<T>(items: readonly T[], key: (item: T) => string): Record<string, unknown>;

// The data is lost at `bucket(...)`, several variables before the read.
export function Grouped() {
  const todos = startQuery().todos();
  const groups = bucket(todos, (todo) => (todo.done ? 'done' : 'open'));
  const open = groups.open as Todo[];
  const first = open[0]!;
  const picked = first;
  return picked.text;
}
