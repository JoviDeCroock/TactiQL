import { startQuery } from '../graphql';

// The controls of QA13 #10: none reads every field. A copy (structuredClone(), Object.assign() into an object made there)
// is followed where it is read, so are the values of a literal listed, console.log() prints what was fetched, an
// interpolation reads no field, and named fields handed to JSON.stringify() are what it gets.
export function Assigned() {
  const todo = startQuery().todo({ id: '1' })!;
  const copy = Object.assign({}, todo);
  return [todo.id, copy.text];
}

export function Cloned() {
  const todo = startQuery().todo({ id: '1' })!;
  return structuredClone(todo).text;
}

export function ValuesOfBox() {
  const todo = startQuery().todo({ id: '1' })!;
  return Object.values({ item: todo })[0]!.done;
}

export function Logged() {
  const todo = startQuery().todo({ id: '1' })!;
  console.log(todo);
  return todo.id;
}

export function Interpolated() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, `${todo}`];
}

export function Named() {
  const todo = startQuery().todo({ id: '1' })!;
  return JSON.stringify({ id: todo.id, text: todo.text });
}

export function Shadowed() {
  const JSON = { stringify: (value: { id: string }) => value.id };
  const todo = startQuery().todo({ id: '1' })!;
  return JSON.stringify(todo);
}
