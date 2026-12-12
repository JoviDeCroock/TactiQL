import { startQuery } from '../graphql';

// Library types the project adds members to. A `declare global` interface adds types, not code: each is still the
// library's, whose code is the language's. As the augmentation is global, every fixture of this project compiles with
// it too. (`Promise`: mutationPromiseAugmented.ts.)
declare global {
  interface Array<T> {
    readonly tag?: string;
  }
  interface Set<T> {
    readonly tag?: string;
  }
  interface Map<K, V> {
    readonly tag?: string;
  }
  interface Iterator<T, TReturn, TNext> {
    readonly tag?: string;
  }
  interface Date {
    readonly tag?: string;
  }
  interface Error {
    readonly tag?: string;
  }
}

class Tagged extends Map<string, number> {}
class Failed extends Error {}

// What runs is the language's own (as guardImplicit.ts's Keep*): the guard is sent, and holds.
export function KeepAugmented(p: { on: boolean; list: number[]; at: Date; failure: Error; iterator: Iterator<number> }) {
  const q = startQuery();
  void new Set(p.list);
  void new Map([[1, p.list.length]]);
  void Array.from(new Set(p.list));
  void (p.at instanceof Date);
  void (p.failure instanceof Error);
  void String(p.at);
  void `${p.at} ${p.failure} ${p.iterator}`;
  void new Tagged();
  void new Failed();
  return p.on ? q.viewer?.name : null;
}

// Iterating them throws nothing (as throwingKinds.ts's Quiet): the value is computed where the query starts.
export function QuietAugmented(list: readonly number[], set: Set<number>, map: Map<string, number>, divisor: bigint) {
  const query = startQuery();
  const items = [...list, ...set];
  for (const _ of list) break;
  for (const [key, n] of map) void [key, n];
  return [items.length, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

// A `Set` or `Map` of the language holds what it is given (as boxes.ts): the fields read from it are selected.
export function SetOfTodos() {
  const q = startQuery();
  return [...new Set(q.todos)][0]!.text;
}

export function MapOfTodos() {
  const q = startQuery();
  return new Map(Object.entries({ item: q.todos[0]! })).get('item')!.done;
}
