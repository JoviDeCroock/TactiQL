import { startMutation, type Todo } from '../graphql';

// A member read off a mutation's promise wherever it goes (QA12 #4): each is undefined, whatever the mutation selects.
export function Aliased(text: string) {
  const mutation = startMutation();
  const pending = mutation.addTodo({ text });
  // @ts-expect-error The value is still a Promise.
  return pending.author;
}

export function Returned(text: string) {
  const mutation = startMutation();
  const send = () => mutation.addTodo({ text });
  // @ts-expect-error Returning a Promise from a helper does not unwrap it.
  return send().author;
}

export function Chosen(text: string, fallback: Promise<{ author: null }>, open: boolean) {
  const mutation = startMutation();
  // @ts-expect-error Either side is a Promise.
  return (open ? mutation.addTodo({ text }) : fallback).author;
}

export function AllUnawaited(text: string) {
  const mutation = startMutation();
  // @ts-expect-error Promise.all gives a Promise too.
  return Promise.all([mutation.addTodo({ text })])[0];
}

export function SetAgain(text: string, wait: boolean) {
  const mutation = startMutation();
  let pending: Promise<Todo> | { author: null } = mutation.addTodo({ text });
  if (wait) pending = { author: null };
  // @ts-expect-error Still a Promise unless set again.
  return pending.author;
}
