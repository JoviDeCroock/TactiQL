import { startQuery, type Todo } from '../graphql';

// Objects of functions another module changes (changedRegistriesWriter.ts): a call of one
// of their functions with data is an error naming where, never what the function written
// here reads.
export const assigned = { text: (todo: Todo) => todo.text as unknown };
export const merged = { text: (todo: Todo) => todo.text as unknown };
export const keyed = { text: (todo: Todo) => todo.text as unknown };
export const reexported = { text: (todo: Todo) => todo.text as unknown };
export const loaded = { text: (todo: Todo) => todo.text as unknown };

export function Assigned() {
  return assigned.text(startQuery().todos({ limit: 1 })[0]!);
}
export function Merged() {
  return merged.text(startQuery().todos({ limit: 2 })[0]!);
}
export function Keyed(key: 'text') {
  return keyed[key](startQuery().todos({ limit: 3 })[0]!);
}
export function Reexported() {
  return reexported.text(startQuery().todos({ limit: 4 })[0]!);
}
export function Loaded() {
  return loaded.text(startQuery().todos({ limit: 5 })[0]!);
}
