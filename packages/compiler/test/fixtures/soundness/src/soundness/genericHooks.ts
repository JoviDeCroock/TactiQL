import { useMemo } from 'react';
import { startQuery } from '../graphql';

// A generic hook that computes from what it is given, again whenever that changes.
function useSorted<T>(items: readonly T[], by: (item: T) => string) {
  return useMemo(() => [...items].sort((a, b) => by(a).localeCompare(by(b))), [items, by]);
}
function useFiltered<T>(items: readonly T[], keep: (item: T) => boolean) {
  return useMemo(() => items.filter(keep), [items, keep]);
}
function useParts<T>(items: readonly T[], keep: (item: T) => boolean) {
  const parts = useMemo(() => ({ kept: items.filter((item) => keep(item)), first: items[0] }), [items, keep]);
  return { ...parts, count: parts.kept.length };
}

export function HookSorted() {
  return useSorted(startQuery().todos({ limit: 3 }), (todo) => todo.text).map((todo) => todo.author?.name);
}
export function HookFiltered() {
  return useFiltered(startQuery().todos({ limit: 3 }), (todo) => todo.text !== 'todo 2').map((todo) => todo.done);
}
export function HookParts() {
  const { kept, first, count } = useParts(startQuery().todos({ limit: 3 }), (todo) => todo.done);
  return [kept.map((todo) => todo.text), first?.author?.name, count];
}
