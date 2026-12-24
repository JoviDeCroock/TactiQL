import { useMemo } from 'react';
import { startQuery } from '../graphql';

// `items` is not among the dependencies: the list may be one of an earlier query's.
function useStale<T>(items: readonly T[], by: (item: T) => string) {
  return useMemo(() => [...items].sort((a, b) => by(a).localeCompare(by(b))), [by]);
}
export function HookStale() {
  return useStale(startQuery().todos({ limit: 3 }), (todo) => todo.text).map((todo) => todo.author?.name);
}
