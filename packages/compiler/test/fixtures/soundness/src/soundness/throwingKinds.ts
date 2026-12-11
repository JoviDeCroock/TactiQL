import { startQuery } from '../graphql';

// Code that cannot throw, run before a value that may (QA12 #2): the value is computed where the
// query starts, as nothing before it can throw in its place. Each kind of throwingKindsErrors.ts,
// on what it cannot throw on: a template of a string, a spread and for...of of a list, a Set and a
// Map, a pattern of an object that is there, `==` with null, arithmetic on numbers, a default
// that is a literal.
function scaled(value: number, by = 2) {
  return value * by;
}

export function Quiet(
  text: string,
  list: readonly number[],
  set: Set<number>,
  map: Map<string, number>,
  pair: [number, string],
  point: { x: number } | null,
  divisor: bigint,
) {
  const query = startQuery();
  const label = `input: ${text}`;
  const items = [...list, ...set];
  for (const _ of list) break;
  for (const [key, n] of map) void [key, n];
  const [first, name] = pair;
  const { x } = point ?? { x: 0 };
  const missing = point == null;
  const total = scaled(first * 2 + x) + (text + 1).length;
  const copy = { ...point, label, items, name, missing, total };
  return [copy.total, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}
