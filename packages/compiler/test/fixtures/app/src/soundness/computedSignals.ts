import type { ReadonlySignal, Signal } from '@preact/signals';
import { startQuery } from '../graphql';

// A computed signal made out of sight (handed in): the compiler cannot see what it is
// computed from, so a write to that while rendering compiles, and the development check
// catches it at the read: the value there is not the one the query was started with.
export function HiddenComputed(base: Signal<number>, total: ReadonlySignal<number>) {
  const q = startQuery();
  base.value = 6;
  return q.todos({ limit: total.value }).length;
}

// The same computed read without a write in between: what was sent is what is read.
export function HiddenComputedFine(base: Signal<number>, total: ReadonlySignal<number>) {
  base.value = 2;
  const q = startQuery();
  return q.todos({ limit: total.value }).length;
}
