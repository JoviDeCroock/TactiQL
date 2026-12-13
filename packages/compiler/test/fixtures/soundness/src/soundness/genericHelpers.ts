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
