import type { Todo } from './graphql';

// `limit` is both the guard and the value.
export function ArgBoth({ todo, limit }: { todo: Todo; limit?: number }) {
  return limit ? todo.comments({ first: limit }).length : 0;
}
