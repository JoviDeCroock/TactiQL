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

export function dynamicFragment(todo: Todo, first: number) {
  return todo.comments({ first: Math.round(first * 2) }).length;
}
