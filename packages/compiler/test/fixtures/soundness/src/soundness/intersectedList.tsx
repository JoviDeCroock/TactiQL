import { withTotal } from 'intersected-list';
import { startQuery } from '../graphql';

// The rows come back as the data itself, in a list with a total: read where they are read, as `sortBy`'s are.
export function TotalledTodos() {
  const todos = withTotal(startQuery().todos({ limit: 2 }));
  return `${todos.total}: ${todos.map((todo) => todo.text).join()}`;
}
