import { startQuery, type Todo } from '../graphql';

// A function of the project run through .call(), .apply() or Reflect.apply() with a list written out, or .bind(), reads
// what it is handed as the direct call does: each parameter gets the argument the built-in hands it.
function readText(todo: Todo) {
  return todo.text;
}

function readSecond(this: unknown, count: number, todo: Todo) {
  return `${count}: ${todo.text}`;
}

function readPair(first: Todo, second: Todo) {
  return [first.text, second.done];
}

export function Called() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, readText.call(null, todo)];
}

export function Applied() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, readText.apply(null, [todo])];
}

export function AppliedConst() {
  const todo = startQuery().todo({ id: '1' })!;
  const args = [todo] as const;
  // @ts-expect-error: apply() given a readonly tuple, on purpose
  return [todo.id, readText.apply(null, args)];
}

export function Reflected() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, Reflect.apply(readText, null, [todo])];
}

export function OwnThis() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, readSecond.call(null, 2, todo)];
}

export function BoundAndCalled() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, readText.bind(null, todo)()];
}

export function BoundEmpty() {
  const todo = startQuery().todo({ id: '1' })!;
  const read = readText.bind(null);
  return [todo.id, read(todo)];
}

export function BoundConst() {
  const todo = startQuery().todo({ id: '1' })!;
  const read = readText.bind(null, todo);
  return [todo.id, read()];
}

export function BoundThenGiven() {
  const todo = startQuery().todo({ id: '1' })!;
  const other = startQuery().todo({ id: '2' })!;
  return [todo.id, other.id, readPair.bind(null, todo)(other)];
}

// What a call of what .bind() made returns: what the function returns, given the arguments bound and then the call's.
function pickSecond(count: number, todo: Todo) {
  return count > 0 ? todo : undefined;
}

export function BoundResult() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, pickSecond.bind(null, 1)(todo)?.text, pickSecond.bind(null, 1, todo)()?.done];
}

const authorOf = (todo: Todo) => todo.author;
const named = (todo: Todo) => ({ name: todo.text });

export function BoundResultOfSeveral(second: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  const pick = second ? authorOf : named;
  return [todo.id, pick.bind(undefined)(todo)!.name];
}
