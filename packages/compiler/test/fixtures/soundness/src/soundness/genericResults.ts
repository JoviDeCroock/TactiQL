import { startQuery } from '../graphql';

// The app's own generic helpers whose result holds what they were given: what is read of the result is selected
// on every source it can come from.
function groupBy<T>(items: readonly T[], key: (item: T) => string): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  for (const item of items) (out[key(item)] ??= []).push(item);
  return out;
}
function keyBy<T, K extends keyof T>(items: readonly T[], key: K): Record<string, T> {
  const out: Record<string, T> = {};
  for (const item of items) out[String(item[key])] = item;
  return out;
}
function choose<T>(a: T | undefined, make: () => T): T {
  return a ?? make();
}
function readVia<T, K extends keyof T>(item: T, key: K, other: () => K): T[K] {
  void key;
  return item[other()];
}

// What comes back holds the elements: what is read of it is selected on the list (done by the callback, text after).
export function GroupByCallback() {
  const groups = groupBy(startQuery().todos({ limit: 2 }), (todo) => (todo.done ? 'done' : 'open'));
  return Object.values(groups).flat().map((todo) => todo.text);
}
export function KeyBy() {
  const byId = keyBy(startQuery().todos({ limit: 2 }), 'id');
  return [byId['1']?.text, byId['2']?.text];
}
// A callback that supplies an alternative T: what is read of the result is selected on both sources.
export function Choose() {
  const [first] = startQuery().todos({ limit: 1 });
  return choose(first, () => startQuery().todo({ id: '2' })!).text;
}
// The key read comes from a callback, not from the key argument: text.
export function CallbackKey() {
  const [first] = startQuery().todos({ limit: 1 });
  return readVia(first!, 'done', () => 'text');
}
