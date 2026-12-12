import { startQuery } from '../graphql';

// Schema data handed to a callee whose type says nothing of the function that runs: `Function`, `unknown` narrowed
// to it, `(...args: any[]) => any`. What it reads cannot be fetched, whatever else the program reads of the data:
// TACTIQL1007. Was (QA12 #8): reading `todo.id` first left only a warning out, and the callee's reads were not fetched.

declare const broad: Function;
declare const explicit: (...args: any[]) => any;

export function Broad() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, broad(todo)];
}

export function Explicit() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, explicit(todo)];
}

export function ThroughUnknown(value: unknown) {
  const todo = startQuery().todo({ id: '1' })!;
  if (typeof value !== 'function') return;
  return [todo.id, value(todo)];
}
