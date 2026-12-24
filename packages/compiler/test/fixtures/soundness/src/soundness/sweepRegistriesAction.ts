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

export async function Destructured() {
  const mutation = startMutation();
  const [run] = useAction((todo: Todo) => {
    void columns.map(({ cell }) => cell(todo));
    return mutation.deleteTodo({ id: todo.id }, { refetch: false });
  });
  return run(startQuery().todos({ limit: 1 })[0]!);
}

export async function Index() {
  const mutation = startMutation();
  const [run] = useAction((todo: Todo) => {
    void columns[1]!.cell(todo);
    return mutation.deleteTodo({ id: todo.id }, { refetch: false });
  });
  return run(startQuery().todos({ limit: 1 })[0]!);
}

export async function ComputedKey() {
  const mutation = startMutation();
  const [run] = useAction((todo: Todo) => {
    void (['text', 'author'] as const).map((key) => cells[key](todo));
    return mutation.deleteTodo({ id: todo.id }, { refetch: false });
  });
  return run(startQuery().todos({ limit: 1 })[0]!);
}

export async function Values() {
  const mutation = startMutation();
  const [run] = useAction((todo: Todo) => {
    void Object.values(cells).map((cell) => cell(todo));
    return mutation.deleteTodo({ id: todo.id }, { refetch: false });
  });
  return run(startQuery().todos({ limit: 1 })[0]!);
}

export async function Entries() {
  const mutation = startMutation();
  const [run] = useAction((todo: Todo) => {
    void Object.entries(cells).map(([, cell]) => cell(todo));
    return mutation.deleteTodo({ id: todo.id }, { refetch: false });
  });
  return run(startQuery().todos({ limit: 1 })[0]!);
}

export async function MappedOut() {
  const mutation = startMutation();
  const [run] = useAction((todo: Todo) => {
    void columns.map((column) => column.cell).map((cell) => cell(todo));
    return mutation.deleteTodo({ id: todo.id }, { refetch: false });
  });
  return run(startQuery().todos({ limit: 1 })[0]!);
}

export async function Filtered() {
  const mutation = startMutation();
  const [run] = useAction((todo: Todo) => {
    void columns.filter((column) => column.title !== 'x').map((column) => column.cell(todo));
    return mutation.deleteTodo({ id: todo.id }, { refetch: false });
  });
  return run(startQuery().todos({ limit: 1 })[0]!);
}

export async function Helper() {
  const mutation = startMutation();
  const [run] = useAction((todo: Todo) => {
    void applyAll(columns, todo);
    return mutation.deleteTodo({ id: todo.id }, { refetch: false });
  });
  return run(startQuery().todos({ limit: 1 })[0]!);
}

export async function Conditional() {
  const mutation = startMutation();
  const [run] = useAction((todo: Todo) => {
    void (todo.done ? cells.text : cells.author)(todo);
    return mutation.deleteTodo({ id: todo.id }, { refetch: false });
  });
  return run(startQuery().todos({ limit: 1 })[0]!);
}

export async function Methods() {
  const mutation = startMutation();
  const [run] = useAction((todo: Todo) => {
    void methodColumns.map((column) => column.cell(todo));
    return mutation.deleteTodo({ id: todo.id }, { refetch: false });
  });
  return run(startQuery().todos({ limit: 1 })[0]!);
}
