import { startQuery } from '../graphql';

type Groups = Partial<Record<string, { text: string }[]>>;

// What a library call groups, typed by where its result is written: followed through what does not change the
// value's type, or a cast that is not on the data (gapCastGroupBy.ts's neighbours).
export function Plain() {
  const groups: Groups = Object.groupBy(startQuery().todos({ limit: 2 }), () => 'all');
  return Object.values(groups).flatMap((group) => group!.map((todo) => todo.text));
}
export function NonNull() {
  const groups: Groups = Object.groupBy(startQuery().todos({ limit: 2 })!, () => 'all');
  return Object.values(groups).flatMap((group) => group!.map((todo) => todo.text));
}
export function Satisfies() {
  const groups: Groups = Object.groupBy(startQuery().todos({ limit: 2 }) satisfies readonly { text: string }[], () => 'all');
  return Object.values(groups).flatMap((group) => group!.map((todo) => todo.text));
}
export function CastCallback() {
  const groups: Groups = Object.groupBy(startQuery().todos({ limit: 2 }), (() => 'all') as never);
  return Object.values(groups).flatMap((group) => group!.map((todo) => todo.text));
}
export function CastResult() {
  const groups = Object.groupBy(startQuery().todos({ limit: 2 }), () => 'all') as never as Groups;
  return Object.values(groups).flatMap((group) => group!.map((todo) => todo.text));
}
export function MapGroupBy() {
  const groups: Map<string, { text: string }[]> = Map.groupBy(startQuery().todos({ limit: 2 }), () => 'all');
  return [...groups.values()].flatMap((group) => group.map((todo) => todo.text));
}
