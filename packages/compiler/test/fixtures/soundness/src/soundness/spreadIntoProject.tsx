import { useMemo } from 'react';
import { startQuery, type Todo } from '../graphql';

// Arguments spread into a function of the project from a list the compiler reads: a list written in place, or a `const` of
// one no code changes. The items land where they would written out, and what the function reads of them is selected. Each
// was silent: the query selected only the todo's key.

function spreadText(todo: Todo) {
  return todo.text;
}

function spreadPair(todo: Todo, mark: string) {
  return `${todo.author?.name}${mark}`;
}

function spreadAfter(mark: string, todo: Todo) {
  return mark + String(todo.done);
}

function spreadField(todo: Todo, key: 'text' | 'id') {
  return todo[key];
}

function useSpreadText(todo: Todo) {
  return useMemo(() => todo.text, [todo]);
}

function SpreadRow({ todo }: { todo: Todo }) {
  return <i>{todo.author?.name}</i>;
}

const spreadHelpers = { text(todo: Todo) { return todo.text; } };
const spreadMaybe: ((todo: Todo) => string) | undefined = Math.random() > 1 ? undefined : spreadText;

export function SpreadNamedList() {
  const todo = startQuery().todo({ id: '1' })!;
  const args = [todo] as const;
  return <p>{spreadText(...args)}</p>;
}

export function SpreadInPlace() {
  const todo = startQuery().todo({ id: '1' })!;
  return <p>{spreadText(...([todo] as [Todo]))}</p>;
}

export function SpreadTyped() {
  const todo = startQuery().todo({ id: '1' })!;
  const args: [Todo] = [todo];
  return <p>{spreadText(...args)}</p>;
}

export function SpreadTwo() {
  const todo = startQuery().todo({ id: '1' })!;
  const args = [todo, '!'] as const;
  return <p>{spreadPair(...args)}</p>;
}

export function SpreadKey() {
  const todo = startQuery().todo({ id: '1' })!;
  return <p>{spreadField(...[todo, 'text'] as const)}</p>;
}

export function SpreadInMap() {
  const todos = startQuery().todos({ limit: 3 });
  return <ul>{todos.map((each) => {
    const args = [each] as const;
    return <li key={each.id}>{spreadPair(...args, '.')}</li>;
  })}</ul>;
}

export function SpreadAfterPlain() {
  const todo = startQuery().todo({ id: '1' })!;
  const args = [todo] as const;
  return <p>{spreadAfter('x', ...args)}</p>;
}

export function SpreadHook() {
  const todo = startQuery().todo({ id: '1' })!;
  const args = [todo] as const;
  return <p>{useSpreadText(...args)}</p>;
}

export function SpreadComponent() {
  const todo = startQuery().todo({ id: '1' })!;
  const args = [{ todo }] as const;
  return <p>{SpreadRow(...args)}</p>;
}

export function SpreadMethod() {
  const todo = startQuery().todo({ id: '1' })!;
  const args = [todo] as const;
  return <p>{spreadHelpers.text(...args)}</p>;
}

export function SpreadOptional() {
  const todo = startQuery().todo({ id: '1' })!;
  const args = [todo] as const;
  return <p>{spreadMaybe?.(...args)}</p>;
}

// A function that takes no schema data from there on loses nothing, and is not refused.
function spreadFormat(first: unknown, second: unknown) {
  return String(first) + String(second);
}

export function SpreadUnknown() {
  const todo = startQuery().todo({ id: '1' })!;
  let pair = [todo, 'x'] as const;
  pair = [todo, 'x'] as const;
  return <p>{spreadFormat(...pair)}{todo.text}</p>;
}
