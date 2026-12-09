import { startQuery, type Todo } from '../graphql';

// A callback whose parameter is annotated with the schema type, handed to a library function that calls it with the
// data passed alongside (was: no source for it, and done read and not fetched).
export function GroupAnnotated() {
  const groups: Partial<Record<string, Todo[]>> = Object.groupBy(startQuery().todos({ limit: 2 }), (todo: Todo) => String(todo.done));
  return (groups.true ?? []).map((todo) => todo.text);
}
export function GroupAnnotatedUntyped() {
  const groups = Object.groupBy(startQuery().todos({ limit: 2 }), (todo: Todo) => String(todo.done));
  return (groups.true ?? []).map((todo) => todo.text);
}
export function MapGroupAnnotated() {
  const groups = Map.groupBy(startQuery().todos({ limit: 2 }), (todo: Todo) => todo.done);
  return (groups.get(true) ?? []).map((todo) => todo.text);
}
export function FromAnnotated() {
  return Array.from(startQuery().todos({ limit: 2 }), (todo: Todo) => String(todo.done));
}
