import { startQuery, type Todo, type User } from '../graphql';

function pass(t: Todo): Todo;
function pass(s: string): string;
function pass(x: Todo | string) {
  return x;
}

// The implementation of an overloaded function returns what it is passed.
export function Overloaded() {
  const t = startQuery().todo({ id: '1' })!;
  return pass(t).text;
}

class Picker {
  author(t: Todo): User | null | undefined;
  author(t: undefined): undefined;
  author(t: Todo | undefined) {
    return t?.author;
  }
}

// An overloaded method.
export function OverloadedMethod() {
  const t = startQuery().todo({ id: '2' })!;
  return new Picker().author(t)?.name;
}

function label(t: Todo): string;
function label(t: Todo, prefix: string): string;
function label(t: Todo, prefix = '') {
  return prefix + t.text;
}

// Data passed to an overloaded function whose implementation reads it.
export function OverloadedReader() {
  const t = startQuery().todo({ id: '3' })!;
  return label(t, '> ');
}
