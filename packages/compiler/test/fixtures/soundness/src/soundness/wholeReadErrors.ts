import { startQuery } from '../graphql';

// Schema data handed whole to a function that reads or lists every field the object has (QA13 #10): the query selects
// the fields code reads by name, so these got only what other code read. Each is TACTIQL1351.
export function Stringified() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, JSON.stringify(todo)];
}

export function Keys() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, Object.keys(todo)];
}

export function Entries() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, Object.entries(todo)];
}

export function Listed() {
  const todo = startQuery().todo({ id: '1' })!;
  const keys: string[] = [];
  for (const key in todo) keys.push(key);
  return [todo.id, keys];
}

export function AssignedOut(target: object) {
  const todo = startQuery().todo({ id: '1' })!;
  Object.assign(target, todo);
  return todo.id;
}

export function Responded() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, Response.json(todo)];
}

export function KeysOfCopy() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, Object.keys({ ...todo })];
}

export function StringifiedBox() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, JSON.stringify({ item: todo })];
}

export function StringifiedCopy() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, JSON.stringify({ ...todo })];
}

// A project's augmentation of the global JSON adds a declaration in the project; the value is still the global's.
declare global {
  interface JSON {
    readonly pretty?: boolean;
  }
}

export function AugmentedGlobal() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, JSON.stringify(todo)];
}
