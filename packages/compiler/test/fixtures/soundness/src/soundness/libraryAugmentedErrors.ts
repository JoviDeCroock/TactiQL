import { startQuery } from '../graphql';

// Members the project adds to library types. Their code is a patched prototype (`Array.prototype.eachTodo = ...`) the
// compiler does not see: what it reads of the data, gives back, or calls a function with, is not followed. Each is
// TACTIQL1007 at the access, never a read left out of the query.
declare global {
  interface ReadonlyArray<T> {
    eachItem(visit: (item: T) => unknown): void;
    readonly firstItem: T | undefined;
    countDone(): number;
  }
  interface Array<T> {
    lastItem(): T | undefined;
  }
  interface Set<T> {
    anyItem(): T | undefined;
  }
}

export function CallsAdded() {
  const todos = startQuery().todos({ limit: 2 });
  todos.eachItem((todo) => todo.text);
  return todos.length;
}

export function GetterAdded() {
  const todos = startQuery().todos({ limit: 2 });
  return todos.firstItem?.text;
}

export function SetAdded() {
  const todos = startQuery().todos({ limit: 2 });
  return new Set(todos).anyItem()?.done;
}

export function CountAdded() {
  const todos = startQuery().todos({ limit: 2 });
  return todos.countDone();
}

export function CopyAdded() {
  const todos = startQuery().todos({ limit: 2 });
  return [...todos].lastItem()?.text;
}

export function FieldListAdded() {
  const query = startQuery();
  return query.todos.firstItem?.text;
}
