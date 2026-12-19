import { startQuery, type Todo } from '../graphql';
export { __React, __ReactDOM } from './_rt';

// Copies of the data. None by structuredClone, which cannot copy the oracle's data (proxies that record reads).

function Show({ todo }: { todo: Todo & { extra: number } }) {
  return <p>{todo.author?.name} {todo.extra}</p>;
}
function ShowCopy({ todo }: { todo: Todo }) {
  return <p>{todo.tags.join(', ')}</p>;
}

export function JsonCopy() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const copy = JSON.parse(JSON.stringify(todo)) as Todo;
  return <p>{copy.text}</p>;
}
export function SpreadPassed() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Show todo={{ ...todo, extra: 1 }} />;
}
export function EntriesCopy() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const copy = Object.fromEntries(Object.entries(todo)) as Todo;
  return <p>{copy.text}</p>;
}
export function JsonCopyPassed() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <ShowCopy todo={JSON.parse(JSON.stringify(todo))} />;
}
export function AssignCopy() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const copy = Object.assign({}, todo);
  return <p>{copy.done ? 'x' : ''}</p>;
}

function ShowPlain({ todo }: { todo: Todo }) {
  return <p>{todo.author?.name}</p>;
}
export function SpreadPlain() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <ShowPlain todo={{ ...todo }} />;
}
export function SpreadConst() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const copy = { ...todo, extra: 1 };
  return <Show todo={copy} />;
}
function showName(todo: Todo & { extra: number }) {
  return todo.author?.name;
}
export function SpreadToFunction() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <p>{showName({ ...todo, extra: 1 })}</p>;
}

function ShowText({ todo }: { todo: Todo }) {
  return <p>{todo.text}</p>;
}
export function SpreadTopField() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <ShowText todo={{ ...todo }} />;
}
export function SpreadInline() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const Inner = ({ value }: { value: Todo }) => <p>{value.done ? 'x' : ''}</p>;
  return <Inner value={{ ...todo }} />;
}
