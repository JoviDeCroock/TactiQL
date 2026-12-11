import { startQuery, type Todo } from '../graphql';

// What .call(), .apply() and .bind() hand on where the compiler cannot follow it: a list whose items it cannot see, schema
// data as `this` (what a function reads of `this` is not followed), and what .bind() returns handed on, not only called.
function readText(todo: Todo) {
  return todo.text;
}

function readThis(this: Todo) {
  return this.text;
}

export function AppliedUnseen(lists: Todo[][]) {
  const todos = startQuery().todos({ limit: 2 });
  lists.push([...todos]);
  return readText.apply(null, lists[0] as [Todo]);
}

export function ThisCalled() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, readThis.call(todo)];
}

export function ThisBound() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, readThis.bind(todo)()];
}

export function BoundHandedOn(run: (read: () => string) => string) {
  const todo = startQuery().todo({ id: '1' })!;
  const read = readText.bind(null, todo);
  return [todo.id, run(read)];
}
