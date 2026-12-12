import { startQuery } from '../graphql';
import { qaMapFns, qaMapSet } from './qa8MapDefs';

// What the compiler does not follow to every function it may be: TACTIQL1055 naming the value, never the first function only.
export function ValuesNext() {
  return qaMapFns.values().next().value!(startQuery().todos({ limit: 1 })[0]!);
}
export function MappedFrom() {
  return Array.from(qaMapFns, ([, fn]) => fn)[0]!(startQuery().todos({ limit: 2 })[0]!);
}
export function SetOf() {
  const todo = startQuery().todos({ limit: 3 })[0]!;
  for (const fn of qaMapSet) fn(todo);
}
