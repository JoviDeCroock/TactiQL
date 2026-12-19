// Generated combinations: each form of registries.ts with one feature. Every export runs against the executor.
import { startMutation, startPages, startQuery, useAction, type Todo, type User } from '../graphql'; import { createContext } from 'react';

const SIZES = { avatar: 40 as number };
export const Theme = createContext({ size: 24 });

const columns: { title: string; cell: (todo: Todo) => unknown }[] = [
  { title: 'Text', cell: (todo: Todo) => todo.text },
  { title: 'Author', cell: (todo: Todo) => todo.author?.name },
];
const cells = {
  text: (todo: Todo) => todo.text as unknown,
  author: ((todo: Todo) => todo.author?.name) as (todo: Todo) => unknown,
};
const methodColumns: { title: string; cell(todo: Todo): unknown }[] = [
  { title: 'Text', cell(todo: Todo) { return todo.text; } },
  { title: 'Author', cell(todo: Todo) { return todo.author?.name; } },
];
function applyAll(list: typeof columns, todo: Todo) {
  return list.map((column) => column.cell(todo));
}

export function Destructured() {
  const m = new Map<string, unknown>();
  for (const todo of startQuery().todos({ limit: 2 })) m.set(todo.id, columns.map(({ cell }) => cell(todo)));
  return [...m.values()];
}

export function Index() {
  const m = new Map<string, unknown>();
  for (const todo of startQuery().todos({ limit: 2 })) m.set(todo.id, columns[1]!.cell(todo));
  return [...m.values()];
}

export function ComputedKey() {
  const m = new Map<string, unknown>();
  for (const todo of startQuery().todos({ limit: 2 })) m.set(todo.id, (['text', 'author'] as const).map((key) => cells[key](todo)));
  return [...m.values()];
}

export function Values() {
  const m = new Map<string, unknown>();
  for (const todo of startQuery().todos({ limit: 2 })) m.set(todo.id, Object.values(cells).map((cell) => cell(todo)));
  return [...m.values()];
}

export function Entries() {
  const m = new Map<string, unknown>();
  for (const todo of startQuery().todos({ limit: 2 })) m.set(todo.id, Object.entries(cells).map(([, cell]) => cell(todo)));
  return [...m.values()];
}

export function MappedOut() {
  const m = new Map<string, unknown>();
  for (const todo of startQuery().todos({ limit: 2 })) m.set(todo.id, columns.map((column) => column.cell).map((cell) => cell(todo)));
  return [...m.values()];
}

export function Filtered() {
  const m = new Map<string, unknown>();
  for (const todo of startQuery().todos({ limit: 2 })) m.set(todo.id, columns.filter((column) => column.title !== 'x').map((column) => column.cell(todo)));
  return [...m.values()];
}

export function Helper() {
  const m = new Map<string, unknown>();
  for (const todo of startQuery().todos({ limit: 2 })) m.set(todo.id, applyAll(columns, todo));
  return [...m.values()];
}

export function Conditional() {
  const m = new Map<string, unknown>();
  for (const todo of startQuery().todos({ limit: 2 })) m.set(todo.id, (todo.done ? cells.text : cells.author)(todo));
  return [...m.values()];
}

export function Methods() {
  const m = new Map<string, unknown>();
  for (const todo of startQuery().todos({ limit: 2 })) m.set(todo.id, methodColumns.map((column) => column.cell(todo)));
  return [...m.values()];
}
