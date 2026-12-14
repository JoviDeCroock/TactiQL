import { startQuery } from '../graphql';

// A generic helper that hands the data, alone or in an object it makes, to a function typed to take any value: what that
// reads is out of sight, TACTIQL1352 at the call, as the same handoff says in plain code.

declare function opaque(value: unknown): string;
function wrapInBox<T>(xs: readonly T[]) {
  return opaque({ row: xs[0] });
}
export function InBox() {
  return wrapInBox(startQuery().todos({ limit: 2 }));
}
function wrapRow<T>(xs: readonly T[]) {
  return opaque(xs[0]);
}
export function Alone() {
  return wrapRow(startQuery().todos({ limit: 2 }));
}
export function Plain() {
  const todos = startQuery().todos({ limit: 2 });
  return opaque({ row: todos[0] });
}
