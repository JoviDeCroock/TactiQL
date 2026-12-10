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
