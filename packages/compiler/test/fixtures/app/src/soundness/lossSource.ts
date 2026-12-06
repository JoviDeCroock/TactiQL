import { startQuery, type Todo } from '../graphql';

declare function rank(todos: readonly Todo[]): Todo[];

// A hook that hands back data through code the compiler does not see into.
export function useRanked() {
  const todos = startQuery().todos({ limit: 3 });
  return { ranked: rank(todos), refresh: () => {} };
}
