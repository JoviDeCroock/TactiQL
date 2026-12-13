import { startQuery, type Todo } from '../graphql';

// The app's own generic helpers whose body lets an element or a key go where the call cannot follow it.

// A row stored in module state through an alias, no cast and no any: what one call returns is another call's row.
let previous: object | undefined;
function swap<T extends object>(row: T): T {
  const box = [row];
  const alias: object[] = box;
  if (previous) alias[0] = previous;
  previous = row;
  return box[0]!;
}
export function SwapFirst() {
  const [first] = startQuery().todos({ limit: 1 });
  return swap(first!).id;
}
export function SwapSecond() {
  return swap(startQuery().todo({ id: '2' })!).text;
}

// A row pushed into an array the caller does not read and no reader is traced from.
export const seen: Todo[] = [];
function remember<T>(row: T, into: T[]): void {
  into.push(row);
}
export function PushUntracked() {
  const [first] = startQuery().todos({ limit: 1 });
  remember(first!, seen);
  return first!.id;
}

// The key is written through a widened alias: it reads text where the call says done.
function widened<T, K extends keyof T>(row: T, key: K): T[K] {
  const keys = [key];
  const alias: PropertyKey[] = keys;
  alias[0] = 'text';
  return row[keys[0]!];
}
export function WidenedKey() {
  const [first] = startQuery().todos({ limit: 1 });
  return widened(first!, 'done');
}

// A result mixed from the argument and a source nothing follows: the read of it is not fetched for that source.
const cache = new Map<string, unknown>();
function restore<T>(fallback: T): T {
  return (cache.get('last') ?? fallback) as T;
}
export function OpaqueMix() {
  const [first] = startQuery().todos({ limit: 1 });
  return restore(first!).text;
}
