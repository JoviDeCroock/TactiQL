import { startQuery, type Todo } from '../graphql';

// Functions that hand each other the same object (and a callback): not a recursive component, one flat selection of
// what each reads. Was (QA12 #10): TACTIQL2002, "Recursive components need a query per level". A cycle through a field
// (a component rendering its own kind below) stays TACTIQL2002.

type Reader = (todo: Todo) => string;
const title: Reader = (todo) => todo.text;
const status: Reader = (todo) => String(todo.done);

function first(todo: Todo, depth: number, read: Reader): string {
  return depth === 0 ? read(todo) : second(todo, depth - 1, read);
}
function second(todo: Todo, depth: number, read: Reader): string {
  return depth === 0 ? read(todo) : first(todo, depth - 1, read);
}

export function Bound(depth: number) {
  const todo = startQuery().todo({ id: '1' })!;
  return [first(todo, depth, title), second(todo, depth, status)];
}

// Each reads a field of its own: entered at either, both are fetched.
function ping(todo: Todo, depth: number): string {
  return depth === 0 ? todo.text : pong(todo, depth - 1);
}
function pong(todo: Todo, depth: number): string {
  return depth === 0 ? String(todo.done) : ping(todo, depth - 1);
}

export function FromPong(depth: number) {
  const todo = startQuery().todo({ id: '1' })!;
  return pong(todo, depth);
}

export function Both(depth: number) {
  const todo = startQuery().todo({ id: '1' })!;
  return [ping(todo, depth), pong(todo, depth)];
}
