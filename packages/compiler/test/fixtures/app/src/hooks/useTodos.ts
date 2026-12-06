import { startQuery } from '../graphql';

// Hooks that return data of their own query: each direct caller reads it through a
// consumer fragment the hook's query spreads.
export function useTodos(limit: number) {
  const query = startQuery();
  return query.todos({ limit });
}

export const useViewer = () => startQuery().viewer;

export function useDashboard() {
  const query = startQuery();
  return { todos: query.todos({ limit: 3 }), viewer: query.viewer, title: 'Dashboard' };
}

// A hook built on another one: its callers' reads end up in useTodos' query.
export function useOpen() {
  return useTodos(10).filter((todo) => !todo.done);
}
