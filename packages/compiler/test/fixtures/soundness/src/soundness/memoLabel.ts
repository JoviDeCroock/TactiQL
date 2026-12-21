import type { Todo } from '../graphql';

// Only this module owns the fragment. Editing the comparator leaves it untouched.
export function Label({ todo }: { todo: Todo; flag: boolean }) {
  return todo.text;
}

export function WholeText(todo: Todo) {
  return todo.text;
}
