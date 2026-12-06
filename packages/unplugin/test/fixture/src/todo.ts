import type { Todo } from './graphql';

export function describeTodo(todo: Todo) {
  return todo.text;
}
