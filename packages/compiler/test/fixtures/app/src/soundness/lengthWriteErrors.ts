import { startQuery } from '../graphql';

// A list's length and its elements change each other: `length = 1` drops `[1]`, writing
// `[2]` makes `length` 3. Each writes one of them on the list read after the query
// starts (directly, with a built-in, or through a const alias) and reads the other:
// every one is an error. (The review's programs; they sent a stale value before.)

export function ArrayTruncate(items: number[]) {
  const q = startQuery();
  items.length = 1;
  return q.todos({ limit: items[1] ?? 0 }).length;
}

export function DefineLength(items: number[]) {
  const q = startQuery();
  Object.defineProperty(items, 'length', { value: 1 });
  return q.todos({ limit: items[1] ?? 0 }).length;
}

export function ReflectArrayExtend(items: number[]) {
  const q = startQuery();
  Reflect.set(items, 2, 9);
  return q.todos({ limit: items.length }).length;
}

export function DefineArrayExtend(items: number[]) {
  const q = startQuery();
  Object.defineProperties(items, { 2: { value: 9 } });
  return q.todos({ limit: items.length }).length;
}

export function ArrayExtendThroughAnnotation(items: number[]) {
  const alias: { [key: number]: number } = items;
  const q = startQuery();
  alias[2] = 9;
  return q.todos({ limit: items.length }).length;
}
