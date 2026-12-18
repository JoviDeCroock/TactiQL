// Generated combinations: each form of registries.ts with one feature. Every export runs against the executor.
import { startMutation, startPages, startQuery, useAction, type Todo, type User } from '../graphql'; import { createContext, useContext } from 'react';

const SIZES = { avatar: 40 as number };
export const Theme = createContext({ size: 24 });

const columns: { title: string; cell: (todo: Todo) => unknown }[] = [
  { title: 'Text', cell: (todo: Todo) => todo.text },
  { title: 'Author', cell: (todo: Todo) => todo.author?.avatar({ size: useContext(Theme).size }) },
];
const cells = {
  text: (todo: Todo) => todo.text as unknown,
  author: ((todo: Todo) => todo.author?.avatar({ size: useContext(Theme).size })) as (todo: Todo) => unknown,
};
const methodColumns: { title: string; cell(todo: Todo): unknown }[] = [
  { title: 'Text', cell(todo: Todo) { return todo.text; } },
  { title: 'Author', cell(todo: Todo) { return todo.author?.avatar({ size: useContext(Theme).size }); } },
];
function applyAll(list: typeof columns, todo: Todo) {
  return list.map((column) => column.cell(todo));
}

export function Destructured() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns.map(({ cell }) => cell(todo));
}

export function Index() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns[1]!.cell(todo);
}

export function ComputedKey() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return (['text', 'author'] as const).map((key) => cells[key](todo));
}

export function Values() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return Object.values(cells).map((cell) => cell(todo));
}

export function Entries() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return Object.entries(cells).map(([, cell]) => cell(todo));
}

export function MappedOut() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns.map((column) => column.cell).map((cell) => cell(todo));
}

export function Filtered() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return columns.filter((column) => column.title !== 'x').map((column) => column.cell(todo));
}

export function Helper() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return applyAll(columns, todo);
}

export function Conditional() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return (todo.done ? cells.text : cells.author)(todo);
}

export function Methods() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return methodColumns.map((column) => column.cell(todo));
}
