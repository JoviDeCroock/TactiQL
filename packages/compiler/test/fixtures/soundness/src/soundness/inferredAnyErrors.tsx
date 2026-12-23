import { useActionState, useImperativeHandle, useReducer, type Ref } from 'react';
import { useImperativeHandle as usePreactHandle, useReducer as usePreactReducer, type Ref as PreactRef } from 'preact/hooks';
import { startQuery } from '../graphql';
import { reduceImported } from './inferredAnyReducer';

// Schema data handed to a generic call beside a function whose parameter is typed any: the call infers any for the data, and
// what comes back is read untyped (TACTIQL1160). Each was silent: the query selected only the todo's key.

function reduceLoosely(state: any, action: 'keep') {
  return action === 'keep' ? state : null;
}

export function InferredReducer() {
  const todo = startQuery().todo({ id: '1' })!;
  const [state] = useReducer(reduceLoosely, todo);
  return <p>{state.author.name}</p>;
}

export function InferredReducerImported() {
  const todo = startQuery().todo({ id: '1' })!;
  const [state] = useReducer(reduceImported, todo);
  return <p>{state.author.name}</p>;
}

export function InferredReducerInit() {
  const todo = startQuery().todo({ id: '1' })!;
  const [state] = useReducer((current: any, _action: 'keep') => current, todo, (first) => first);
  return <p>{state.author.name}</p>;
}

export function InferredActionState() {
  const todo = startQuery().todo({ id: '1' })!;
  const [state] = useActionState((previous: any, _form: FormData) => previous, todo);
  return <p>{state.author.name}</p>;
}

function keepThrough<T>(value: T, step: (value: T) => T): T {
  return step(value);
}

export function InferredHelper() {
  const todo = startQuery().todo({ id: '1' })!;
  const kept = keepThrough(todo, (value: any) => value);
  return <p>{kept.author.name}</p>;
}

export function InferredReduce() {
  const todos = startQuery().todos({ limit: 2 });
  const last = todos.reduce((found: any, todo) => todo, null);
  return <p>{last.author.name}</p>;
}

function reduceRest(...args: any[]) {
  return args[0];
}

export function InferredRestReducer() {
  const todo = startQuery().todo({ id: '1' })!;
  const [state] = useReducer(reduceRest, todo);
  return <p>{state.author.name}</p>;
}

export function InferredHandle({ handle }: { handle: Ref<any> }) {
  const todo = startQuery().todo({ id: '1' })!;
  useImperativeHandle(handle, () => todo);
  return <p>{todo.text}</p>;
}

export function InferredHandleObject({ handle }: { handle: Ref<{ todo: any }> }) {
  const todo = startQuery().todo({ id: '1' })!;
  useImperativeHandle(handle, () => ({ todo }));
  return <p>{todo.text}</p>;
}

export function InferredPreactReducer() {
  const todo = startQuery().todo({ id: '1' })!;
  const [state] = usePreactReducer(reduceLoosely, todo);
  return <p>{state.author.name}</p>;
}

export function InferredPreactHandle({ handle }: { handle: PreactRef<any> }) {
  const todo = startQuery().todo({ id: '1' })!;
  usePreactHandle(handle, () => todo);
  return <p>{todo.text}</p>;
}
