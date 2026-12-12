import { useEffect, useMemo } from 'react';
import { startQuery, type Todo } from '../graphql';

// Built-ins that take any or unknown and only compare, keep or convert the reference, print it, or list it as a hook's
// dependency: quiet. A type parameter (`new Set(todos)`, `includes`) reads nothing, and a declared type guard tells
// what the value is.
declare function isTodo(value: unknown): value is Todo;

export function Identities(other: Todo) {
  const todos = startQuery().todos({ limit: 2 });
  const first = todos[0]!;
  const seen = new Set(todos);
  const kept = new WeakMap<Todo, number>([[first, 1]]);
  useEffect(() => undefined, [first]);
  const memo = useMemo(() => first.id, [first]);
  console.log(first);
  return [Object.is(first, other), Array.isArray(todos), Object.isFrozen(first), String(first), Boolean(first), seen.has(other),
    todos.includes(other), todos.indexOf(other), kept.has(other), memo, first.text, other.id, isTodo(first)];
}
