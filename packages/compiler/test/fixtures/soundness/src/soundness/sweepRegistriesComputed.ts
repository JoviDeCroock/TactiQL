// Generated combinations: each form of registries.ts with one feature. Every export runs against the executor.
import { startMutation, startPages, startQuery, useAction, type Todo, type User } from '../graphql'; import { createContext } from 'react';

const SIZES = { avatar: 40 as number };
export const Theme = createContext({ size: 24 });

const columns: { title: string; cell: (todo: Todo, n: number) => unknown }[] = [
  { title: 'Text', cell: (todo: Todo, n: number) => todo.text },
  { title: 'Author', cell: (todo: Todo, n: number) => todo.comments({ first: n * 2 }).length },
];
const cells = {
  text: (todo: Todo, n: number) => todo.text as unknown,
  author: ((todo: Todo, n: number) => todo.comments({ first: n * 2 }).length) as (todo: Todo, n: number) => unknown,
};
const methodColumns: { title: string; cell(todo: Todo, n: number): unknown }[] = [
  { title: 'Text', cell(todo: Todo, n: number) { return todo.text; } },
  { title: 'Author', cell(todo: Todo, n: number) { return todo.comments({ first: n * 2 }).length; } },
];
function applyAll(list: typeof columns, todo: Todo, n: number) {
  return list.map((column) => column.cell(todo, n));
}

export function Destructured(n: number) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns.map(({ cell }) => cell(todo, n));
}

export function Index(n: number) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns[1]!.cell(todo, n);
}

export function ComputedKey(n: number) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return (['text', 'author'] as const).map((key) => cells[key](todo, n));
}

export function Values(n: number) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return Object.values(cells).map((cell) => cell(todo, n));
}

export function Entries(n: number) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return Object.entries(cells).map(([, cell]) => cell(todo, n));
}

export function MappedOut(n: number) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns.map((column) => column.cell).map((cell) => cell(todo, n));
}

export function Filtered(n: number) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns.filter((column) => column.title !== 'x').map((column) => column.cell(todo, n));
}

export function Helper(n: number) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return applyAll(columns, todo, n);
}

export function Conditional(n: number) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return (todo.done ? cells.text : cells.author)(todo, n);
}

export function Methods(n: number) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return methodColumns.map((column) => column.cell(todo, n));
}
