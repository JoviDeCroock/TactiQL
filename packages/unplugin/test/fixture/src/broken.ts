import { startQuery } from './graphql';

export function texts(args: { limit: number }) {
  const query = startQuery();
  return query.todos(args).map((todo) => todo.text);
}
