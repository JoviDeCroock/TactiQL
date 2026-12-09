import type { Todo } from '../graphql';

// A component lazy() loads.
export function LazyWidget({ todo }: { todo: Todo }) {
  return <i>{String(todo.done)}</i>;
}
