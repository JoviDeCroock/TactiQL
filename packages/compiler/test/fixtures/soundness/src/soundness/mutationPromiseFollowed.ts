import { startMutation } from '../graphql'; import { useRef, useState } from 'react';

// A member read off a mutation's promise where it goes beyond a name (QA13 #11): each is undefined, whatever the mutation selects.
export function PendingResolved(text: string) {
  const mutation = startMutation();
  // @ts-expect-error Promise.resolve returns a promise.
  return Promise.resolve(mutation.addTodo({ text })).author;
}

export function PendingDestructured(text: string) {
  const mutation = startMutation();
  const [pending] = [mutation.addTodo({ text })];
  // @ts-expect-error The element is still a promise.
  return pending.author;
}

export function PendingIndexed(text: string) {
  const mutation = startMutation();
  const list = [mutation.addTodo({ text })];
  // @ts-expect-error The element is still a promise.
  return list[0].author;
}

export function InAsyncCall(text: string) {
  const mutation = startMutation();
  // @ts-expect-error The async function returns a promise.
  return (async () => mutation.addTodo({ text }))().author;
}

export function StillPendingAfterFinally(text: string) {
  const mutation = startMutation();
  // @ts-expect-error What finally returns is still a promise.
  return mutation.addTodo({ text }).finally(() => {}).author;
}

// Out of what the compiler follows: reported by the value's type, still the promise.
export function InRef(text: string) {
  const mutation = startMutation();
  const ref = useRef(mutation.addTodo({ text }));
  // @ts-expect-error A ref holds the promise.
  return ref.current.author;
}

export function InState(text: string) {
  const mutation = startMutation();
  const [pending] = useState(mutation.addTodo({ text }));
  // @ts-expect-error State holds the promise.
  return pending.author;
}
