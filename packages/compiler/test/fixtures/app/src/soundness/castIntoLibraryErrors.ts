import { startQuery } from '../graphql';

type Groups = Partial<Record<string, { text: string }[]>>;

// The data cast to never, any, or unknown and back on its way into a library call: an error at the cast.
export function AngleNever() {
  const todos = startQuery().todos({ limit: 2 });
  const groups: Groups = Object.groupBy(<never>todos, () => 'all');
  return Object.values(groups).flatMap((group) => group!.map((todo) => todo.text));
}
export function MapNever() {
  const todos = startQuery().todos({ limit: 2 });
  const groups: Map<string, { text: string }[]> = Map.groupBy(todos as never, () => 'all');
  return [...groups.values()].flatMap((group) => group.map((todo) => todo.text));
}
export function NeverThenCast() {
  const todos = startQuery().todos({ limit: 2 });
  const groups = Object.groupBy(todos as never, () => 'all') as Groups;
  return Object.values(groups).flatMap((group) => group!.map((todo) => todo.text));
}
export function AsAny() {
  const todos = startQuery().todos({ limit: 2 });
  const groups: Groups = Object.groupBy(todos as any, () => 'all');
  return Object.values(groups).flatMap((group) => group!.map((todo) => todo.text));
}
export function UnknownAndBack() {
  const todos = startQuery().todos({ limit: 2 });
  const groups: Groups = Object.groupBy(todos as unknown as { text: string }[], () => 'all');
  return Object.values(groups).flatMap((group) => group!.map((todo) => todo.text));
}
