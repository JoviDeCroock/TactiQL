import { startQuery, type Todo } from '../graphql';

// chosenFunction.ts as its message advises: each function named, the one chosen called where it is chosen.
function text(todo: Todo) {
  return todo.text;
}
export function Chosen(flag: boolean) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const pickB = (t: Todo) => t.done;
  return flag ? text(todo) : pickB(todo);
}
export function Both(flag: boolean) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const chooseA = (t: Todo) => t.text;
  const chooseB = (t: Todo) => t.done;
  return flag ? chooseA(todo) : chooseB(todo);
}
