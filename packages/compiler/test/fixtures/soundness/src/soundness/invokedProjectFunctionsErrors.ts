import { startQuery, type Todo } from '../graphql';

// What .call(), .apply() and .bind() hand on where the compiler cannot follow it: a list whose items it cannot see, schema
// data as `this` (what a function reads of `this` is not followed), and what .bind() returns handed on, not only called.
function readText(todo: Todo) {
  return todo.text;
}

function readThis(this: Todo) {
  return this.text;
}

export function AppliedUnseen(count: number) {
  const todos = startQuery().todos({ limit: 2 });
  const first = todos.slice(0, count);
  return readText.apply(null, first as [Todo]);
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

// What a call of what .bind() made of a function with a `this` parameter returns is not followed.
function pickOwn(this: unknown, todo: Todo) {
  return todo;
}

export function BoundOwnThisResult() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, pickOwn.bind(null)(todo).text];
}

// A list some code adds to before .apply() runs: its literal is not all it holds, so the items are not taken from it.
function readSecond(first: Todo, second: Todo) {
  return [first.id, second.text];
}

export function AppliedGrown() {
  const todos = startQuery().todos({ limit: 2 });
  const args: Todo[] = [todos[0]!];
  args.push(todos[1]!);
  return [todos.length, readSecond.apply(null, args as [Todo, Todo])];
}
