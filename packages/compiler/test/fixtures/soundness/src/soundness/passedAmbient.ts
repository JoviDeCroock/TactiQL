import { startQuery, type Todo, type User } from '../graphql'; import { createContext, useContext } from 'react';

// A function that receives data passes a value every query can compute on as a child's
// argument: the query computes it where it starts, and the child's read is checked against it.
const SIZES = { avatar: 40 as number };
export const Theme = createContext({ size: 24 });

function avatar(user: User, size: number) {
  return user.avatar({ size });
}

function sized(todo: Todo) {
  return todo.author && avatar(todo.author, SIZES.avatar);
}
export function Const() {
  return startQuery().todos({ limit: 2 }).map((todo) => sized(todo));
}

function themed(todo: Todo) {
  const theme = useContext(Theme);
  return todo.author && avatar(todo.author, theme.size + 1);
}
export function Context() {
  return startQuery().todos({ limit: 2 }).map((todo) => themed(todo));
}

// A provider the compiler cannot see (code out of sight sets it) between the start and the function passing it on.
export function Provided(provide: (value: { size: number }) => void) {
  const todos = startQuery().todos({ limit: 2 });
  provide({ size: 99 });
  return todos.map((todo) => themed(todo));
}
