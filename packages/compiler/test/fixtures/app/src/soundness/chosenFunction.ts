import { startQuery, type Todo } from '../graphql';

// A const holding one of two functions chosen by ?:, called with data.
function text(todo: Todo) {
  return todo.text;
}
export function Chosen(flag: boolean) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const pick = flag ? text : (t: Todo) => t.done;
  return pick(todo);
}
// Both branches written as functions: one error, naming both.
export function Both(flag: boolean) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const choose = flag ? (t: Todo) => t.text : (t: Todo) => t.done;
  return choose(todo);
}
