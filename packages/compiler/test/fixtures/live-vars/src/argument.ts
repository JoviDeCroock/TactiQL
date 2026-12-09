import type { Todo } from './graphql';
import { argued, config, size } from './queries';

// A field argument from a module-level signal (R1): a variable the live query follows.
function first(todo: Todo) {
  return todo.comments({ first: size.value }).length;
}
// From a property of a module-level object: read each time the definition runs, not followed.
export function count() {
  return argued.data.value?.note({ locale: config.locale });
}
export function view() {
  const todo = argued.data.value;
  return todo ? first(todo) : null;
}
// A signal's value passed on as a field argument to a function: computed where the live query runs too.
function firstOf(todo: Todo, count: number) {
  return todo.comments({ first: count }).length;
}
export function passed() {
  const todo = argued.data.value;
  return todo ? firstOf(todo, size.value + 1) : null;
}
