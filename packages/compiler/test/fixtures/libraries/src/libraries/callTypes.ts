import { startQuery, type Todo } from '../graphql';

// Functions whose parameter is typed by the type of what holds them, not by an annotation: an interface with a call
// signature, a generic alias, overloads, an intersection, a callback's type. Each reads `todo.text`.
interface Reader {
  (todo: Todo): string;
}
interface Labelled {
  (todo: Todo): string;
  label?: string;
}
interface Overloaded {
  (todo: Todo): string;
  (todo: Todo, width: number): string;
}
type Fn<P> = (value: P) => string;
type Called = { (todo: Todo): string; label: string };

const byInterface: Reader = (todo) => todo.text;
const byAlias: Fn<Todo> = (todo) => todo.text;
const withProperty: Labelled = (todo) => todo.text;
const overloaded: Overloaded = (todo: Todo) => todo.text;
const intersected: Reader & Labelled = (todo) => todo.text;
const objectType: Called = Object.assign((todo: Todo) => todo.text, { label: 'text' });
const cast = ((todo) => todo.text) as Reader;
const satisfying = ((todo) => todo.text) satisfies Reader;
function each(todo: Todo, read: Reader) {
  return read(todo);
}

export function InterfaceCall() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return byInterface(todo);
}

export function GenericAlias() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return byAlias(todo);
}

export function InterfaceWithProperty() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return withProperty(todo);
}

export function Overloads() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return overloaded(todo);
}

export function Intersection() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return intersected(todo);
}

export function ObjectTypeWithCall() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return objectType(todo);
}

export function AsInterface() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return cast(todo);
}

export function SatisfiesInterface() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return satisfying(todo);
}

export function CallbackTypedByInterface() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return each(todo, (todo) => todo.text);
}
