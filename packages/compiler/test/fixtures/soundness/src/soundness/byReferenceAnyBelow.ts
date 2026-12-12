import type { Todo } from '../graphql';
import { startQuery } from '../graphql';

// A function handed by name where a call gives it schema data, its parameter typed with any at or below the data's
// place: TACTIQL1160, as the call written out is.
function bodies(comments: readonly any[]): string {
  return comments.map((comment) => String(comment.body)).join();
}

function bodiesList(comments: any[]): string {
  return comments.map((comment) => String(comment.body)).join();
}

function bodiesArray(comments: Array<any>): string {
  return comments.map((comment) => String(comment.body)).join();
}

const apply = <A, R>(fn: (value: A) => R, value: A): R => fn(value);

export function Mapped() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return [todo.comments].map(bodies).join();
}

export function Applied() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return apply(bodies, todo.comments);
}

export function List() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return [todo.comments.slice()].map(bodiesList).join();
}

export function ArrayOf() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return apply(bodiesArray, todo.comments.slice());
}

function boxBodies(box: { items: any[] }): string {
  return box.items.map((comment) => String(comment.body)).join();
}

export function Boxed() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return apply(boxBodies, { items: todo.comments.slice() });
}

// A member typed any that the data handed does not fill: nothing lost, what it reads is selected.
function boxText(box: { todo: Todo; extra?: any }): string {
  return box.todo.text;
}

export function Extra() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return apply(boxText, { todo });
}
