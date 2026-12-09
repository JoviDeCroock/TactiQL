import type { Todo } from '../graphql';

// Functions of another module that return what they are given (or something else they are given).
export function passOn<X>(value: X): X {
  return value;
}
export function passOnOr<X>(value: X | undefined, fallback: X): X {
  return value ?? fallback;
}
export function passOnLast<X>(value: X, other: X): X {
  value = other;
  return value;
}
export const textOnly = (todo: Todo): unknown => todo.text;
export const doneOnly = (todo: Todo): unknown => todo.done;
