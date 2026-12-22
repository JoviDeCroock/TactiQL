import { startQuery, type Todo } from './graphql';

declare function loadTodo(): Todo;

export function untraceable() {
  const todo = loadTodo();
  return todo.text;
}

export function lateVariable() {
  const query = startQuery();
  const limit = Math.random();
  return query.todos({ limit }).length;
}

export function dynamicFragment(todo: Todo, first: number, scale: (n: number) => number) {
  return todo.comments({ first: scale(first) }).length;
}
