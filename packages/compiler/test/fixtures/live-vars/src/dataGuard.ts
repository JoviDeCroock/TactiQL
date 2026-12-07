import type { Todo } from './graphql';
import { guarded } from './queries';

// A condition on the live query's own data selects the field unconditionally.
function row(todo: Todo) {
  return guarded.data.value?.done && todo.tags;
}
export function view() {
  const todo = guarded.data.value;
  return todo ? row(todo) : null;
}
