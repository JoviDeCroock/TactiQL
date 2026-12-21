import { startQuery, type Todo } from '../graphql';

export function Typed() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const get: () => Todo = () => todo;
  return get().text;
}
