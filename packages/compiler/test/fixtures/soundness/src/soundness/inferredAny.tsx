import { useImperativeHandle, useReducer, type Ref } from 'react';
import { startQuery, type Todo } from '../graphql';

// The fixes of inferredAnyErrors.tsx, and calls that infer any where nothing of the data comes back typed so: each selects
// what it reads, with no diagnostic.

function reduceTyped(state: Todo, action: 'keep') {
  return action === 'keep' ? state : state;
}

export function InferredReducerFixed() {
  const todo = startQuery().todo({ id: '1' })!;
  const [state] = useReducer(reduceTyped, todo);
  return <p>{state.author?.name}</p>;
}

function keepTyped<T>(value: T, step: (value: T) => T): T {
  return step(value);
}

export function InferredHelperFixed() {
  const todo = startQuery().todo({ id: '1' })!;
  const kept = keepTyped(todo, (value: Todo) => value);
  return <p>{kept.author?.name}</p>;
}

function sameAs<T>(left: T, right: T): boolean {
  return left === right;
}

// `other` is any, so the call infers any for both, but it gives back a boolean: no data comes back.
export function InferredCompared({ other }: { other: any }) {
  const todo = startQuery().todo({ id: '1' })!;
  return <p>{todo.text}{sameAs(todo, other) ? 'same' : 'other'}</p>;
}

export function InferredHandleFields({ handle }: { handle: Ref<any> }) {
  const todo = startQuery().todo({ id: '1' })!;
  useImperativeHandle(handle, () => ({ text: todo.text }));
  return <p>{todo.done ? 'done' : 'open'}</p>;
}
