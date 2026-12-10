import { startQuery } from './graphql';

// A list of todos: what an insert into it, a remove from it and an optimistic value show in.
export function Todos() {
  return startQuery().todos({ limit: 3 }).map((todo) => `${todo.text}:${todo.done ? 'x' : 'o'}`).join(' ');
}
