import type { Todo, User } from './graphql';

// What these return comes from what they are given: callers read from their own data.
export function authorOf(todo: Todo): User | null | undefined {
  return todo.author;
}

export function firstComments(todo: Todo) {
  return todo.comments({ first: 2 });
}

export function useData(props: { todos: readonly Todo[]; viewer: User | null }) {
  const first = props.todos[0];
  return { todos: props.todos, first, viewer: props.viewer, count: props.todos.length };
}

export function eachDone<T extends { done: boolean }>(items: readonly T[], visit: (item: T) => void): void {
  for (const item of items) if (item.done) visit(item);
}
