import { startQuery, type User } from '../graphql';

// Division by zero throws: evaluated where the query starts, the value is computed
// only where the guard of the read holds.
export function Divided(on: boolean, n: bigint) {
  const q = startQuery();
  return on && q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}

// The right side of `??` only runs when the left one is nullish.
export function Fallback(cached: number | undefined, n: bigint) {
  const q = startQuery();
  return cached ?? q.todos({ limit: 1n % n === 0n ? 1 : 2 }).length;
}

// `in` throws on a primitive.
export function KeyIn(p: { o: { n: number } | number }) {
  const q = startQuery();
  return typeof p.o === 'object' && q.todos({ limit: 'n' in p.o ? 1 : 2 }).length;
}

// A symbol cannot be converted to a string.
export function Template(s: string | symbol) {
  const q = startQuery();
  return typeof s === 'string' && q.todos({ limit: `${s}`.length }).length;
}

function avatarOf(user: User, size: number) {
  return user.avatar({ size });
}

// Passed to a fragment: the same holds for the value of its argument.
export function Passed(on: boolean, n: bigint) {
  const viewer = startQuery().viewer;
  return on && viewer && avatarOf(viewer, 1n / n > 0n ? 1 : 2);
}
