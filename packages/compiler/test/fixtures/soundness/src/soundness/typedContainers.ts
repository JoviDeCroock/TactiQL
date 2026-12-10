import { startQuery } from '../graphql';

// A container built of the data, typed by where it is written: the checker infers its type
// arguments from that place, so what it holds is read as the structural type.
export function AnnotatedMap() {
  const todos = startQuery().todos({ limit: 2 });
  const byId: Map<string, { text: string }> = new Map(todos.map((todo) => [todo.id, todo]));
  return [...byId.values()].map((todo) => todo.text);
}

export function TypedMap() {
  const todos = startQuery().todos({ limit: 2 });
  const byId = new Map<string, { done: boolean }>(todos.map((todo) => [todo.id, todo]));
  return [...byId.values()].map((todo) => todo.done);
}

export function FromEntries() {
  const todos = startQuery().todos({ limit: 2 });
  const byId: Record<string, { text: string }> = Object.fromEntries(todos.map((todo) => [todo.id, todo]));
  return Object.values(byId).map((todo) => todo.text);
}

export function GroupBy() {
  const todos = startQuery().todos({ limit: 2 });
  const byDone: Partial<Record<string, { text: string }[]>> = Object.groupBy(todos, (todo) => String(todo.done));
  return Object.values(byDone).flatMap((group) => group!.map((todo) => todo.text));
}
