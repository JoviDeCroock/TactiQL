import { signal } from '@preact/signals';
import { startQuery } from '../graphql';

// A module-level signal read with `.peek()` as a guard (review item 11): computed where the
// query starts and an `@include`, like `.value`.
export const showDescription = signal(true);

export function Peeked(on: boolean) {
  showDescription.value = on;
  return Shown('2');
}

function Shown(id: string) {
  const todo = startQuery().todo({ id });
  return [todo?.id, showDescription.peek() && todo?.text, showDescription.peek() ? todo?.author?.name : 'hidden'];
}

export function Valued(on: boolean) {
  showDescription.value = on;
  const todo = startQuery().todo({ id: '3' });
  return [todo?.id, showDescription.value && todo?.text];
}

// Written between the start and the read: selected whatever it is, as with `.value`.
export function Written(on: boolean) {
  const todo = startQuery().todo({ id: '1' });
  showDescription.value = on;
  return [todo?.id, showDescription.peek() && todo?.text];
}
