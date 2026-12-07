import { startQuery } from './graphql';

export function texts(args: { limit: number; title: string }) {
  const query = startQuery();
  return query.todos(args).map((todo) => todo.text);
}
