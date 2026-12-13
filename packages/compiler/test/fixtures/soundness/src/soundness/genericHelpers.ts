import { startQuery } from '../graphql';

// The app's own generic helpers, called with schema data: what each body reads of an element through its type
// parameters is selected at the call, for the key the call gives, and only that.
function pluck<T, K extends keyof T>(items: readonly T[], key: K): T[K][] {
  return items.map((item) => item[key]);
}
function groupByKey<T, K extends keyof T>(items: readonly T[], key: K): Map<T[K], T[]> {
  const out = new Map<T[K], T[]>();
  for (const item of items) {
    const bucket = out.get(item[key]);
    if (bucket) bucket.push(item);
    else out.set(item[key], [item]);
  }
  return out;
}
function countByKey<T, K extends keyof T>(items: readonly T[], key: K): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) {
    const name = String(item[key]);
    out[name] = (out[name] ?? 0) + 1;
  }
  return out;
}
function pluckFirst<T, K extends keyof T>(items: readonly T[], key: K, unused: K): T[K][] {
  void unused;
  return items.map((item) => item[key]);
}

// Per element of a list, by a key the call gives: done only.
export function Pluck() {
  return pluck(startQuery().todos({ limit: 2 }), 'done');
}
export function MapLoop() {
  return [...groupByKey(startQuery().todos({ limit: 2 }), 'done').keys()];
}
export function RecordLoop() {
  return countByKey(startQuery().todos({ limit: 2 }), 'done');
}
export function DiscardedPluck() {
  const todos = startQuery().todos({ limit: 2 });
  pluck(todos, 'done');
  return todos.length;
}
// One helper at two call sites with different keys, and a key it is given and does not use: each site its own key.
export function SiteDone() {
  return pluck(startQuery().todos({ limit: 2 }), 'done');
}
export function SiteText() {
  return pluck(startQuery().todos({ limit: 2 }), 'text');
}
export function UnusedKey() {
  return pluckFirst(startQuery().todos({ limit: 2 }), 'done', 'text');
}
// A helper reading one row by key: done (followed before generic helpers were).
function cell<T, K extends keyof T>(row: T, key: K): T[K] {
  return row[key];
}
export function Scalar() {
  const [first] = startQuery().todos({ limit: 1 });
  return cell(first!, 'done');
}
// The same helper written as a const arrow, as a method of an object, and with a default for its key: done.
const pluckArrow = <T, K extends keyof T>(items: readonly T[], key: K): T[K][] => items.map((item) => item[key]);
const lists = {
  pluck<T, K extends keyof T>(items: readonly T[], key: K): T[K][] {
    return items.map((item) => item[key]);
  },
};
function pluckOr<T, K extends keyof T>(items: readonly T[], key: K = 'done' as K): T[K][] {
  return items.map((item) => item[key]);
}
export function ArrowPluck() {
  return pluckArrow(startQuery().todos({ limit: 2 }), 'done');
}
export function MethodPluck() {
  return lists.pluck(startQuery().todos({ limit: 2 }), 'done');
}
export function DefaultKey() {
  return pluckOr(startQuery().todos({ limit: 2 }));
}
// Through a copy or a pick of the list first: done.
function sortedBy<T, K extends keyof T>(items: readonly T[], key: K): number {
  return [...items].sort((a, b) => Number(a[key]) - Number(b[key])).length;
}
function firstKeys<T, K extends keyof T>(items: readonly T[], key: K): unknown[] {
  const [first, ...rest] = items;
  return [items.slice(0, 1).map((item) => item[key])[0], items[0]?.[key], items.at(-1)?.[key], first?.[key], rest.length];
}
function presentKeys<T, K extends keyof T>(items: readonly (T | undefined)[], key: K): T[K][] {
  return [...items.filter((item) => item !== undefined), ...items.filter(Boolean)].map((item) => item![key]);
}
function copiedKeys<T, K extends keyof T>(items: readonly T[], key: K): string[] {
  const out: string[] = [];
  for (const [index, item] of Array.from(items).entries()) out.push(`${index}:${String(item[key])}`);
  return out;
}
export function SortedCopy() {
  return sortedBy(startQuery().todos({ limit: 2 }), 'done');
}
export function Picks() {
  return firstKeys(startQuery().todos({ limit: 2 }), 'done');
}
export function FilteredCopy() {
  return presentKeys(startQuery().todos({ limit: 2 }), 'done');
}
export function EntriesLoop() {
  return copiedKeys(startQuery().todos({ limit: 2 }), 'done');
}
// A helper handing the list on to another with the key it is given: what the other reads, by this call's key: done.
function pluckVia<T, K extends keyof T>(items: readonly T[], key: K): T[K][] {
  return pluck(items, key);
}
export function NestedPluck() {
  return pluckVia(startQuery().todos({ limit: 2 }), 'done');
}
// A comparator kept in a const, one of two picked by a conditional: done.
function sortedCount<T, K extends keyof T>(items: readonly T[], key: K, desc = false): number {
  const asc = (a: T, b: T) => Number(a[key]) - Number(b[key]);
  const dsc = (a: T, b: T) => Number(b[key]) - Number(a[key]);
  return items.slice().sort(desc ? dsc : asc).length;
}
export function NamedComparator() {
  return sortedCount(startQuery().todos({ limit: 2 }), 'done');
}
