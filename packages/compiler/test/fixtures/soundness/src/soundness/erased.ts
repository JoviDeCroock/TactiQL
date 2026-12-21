import { startQuery, type Todo } from '../graphql';

// Data that goes through a type that says nothing about its fields, and is cast back
// to one that does, cannot be followed: the casts are errors.
export function Json() {
  const todo = startQuery().todo({ id: '1' })!;
  return (JSON.parse(JSON.stringify(todo)) as { text: string }).text;
}

export function Entries() {
  const todo = startQuery().todo({ id: '1' })!;
  return (Object.fromEntries(Object.entries(todo)) as { text: string }).text;
}

export function BackToSchema() {
  const todo = startQuery().todo({ id: '1' })!;
  return (JSON.parse(JSON.stringify(todo)) as Todo).text;
}

// A field read off the data first is fine: only that value goes through.
export function FieldOnly() {
  const todo = startQuery().todo({ id: '1' })!;
  return JSON.parse(JSON.stringify(todo.text)) as string;
}

// A type assertion does not convert an object to a string. The consumer can
// still read the object, but no parameter of its type carries a fragment.
function show(value: string) {
  return (value as unknown as { author?: { name: string } }).author?.name;
}

export function Scalar() {
  const todo = startQuery().todo({ id: '1' })!;
  return show(todo as unknown as string);
}

export function ScalarAlias() {
  const hidden = startQuery().todo({ id: '1' }) as unknown;
  return hidden && show(hidden as string);
}

export function ScalarField() {
  const todo = startQuery().todo({ id: '1' })!;
  return todo.text as unknown as string;
}
