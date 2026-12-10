import { startQuery } from './graphql';

// One todo by id, with its author: a link the result can move.
export function Detail({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo ? `${todo.text}:${todo.done ? 'x' : 'o'} by ${todo.author?.name ?? '-'}` : '-';
}
