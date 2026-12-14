import { startQuery } from '../graphql';

// A generic helper that spreads the list it is given into a list's `push`: into one declared outside the function, a
// store the call cannot see, TACTIQL1007 there as for one item pushed; into one it makes and returns, followed to where
// the caller reads it.

const kept: unknown[] = [];
function keepAll<T>(xs: readonly T[]) {
  kept.push(...xs);
  return xs.length;
}
export function KeptOutside() {
  return keepAll(startQuery().todos({ limit: 2 }));
}
export function ReadKept() {
  return (kept[0] as { text: string }).text;
}
function copyAll<T>(xs: readonly T[]) {
  const out: T[] = [];
  out.push(...xs);
  return out;
}
export function CopiedHere() {
  return copyAll(startQuery().todos({ limit: 2 })).map((todo) => todo.done);
}
