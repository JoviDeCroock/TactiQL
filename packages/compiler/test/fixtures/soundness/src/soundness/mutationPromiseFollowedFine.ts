import { startMutation, type Todo } from '../graphql';

// Unwrapped where the promise goes (QA13 #11): the result's fields are selected.
export async function Resolved(text: string) {
  const mutation = startMutation();
  return (await Promise.resolve(mutation.addTodo({ text }))).author?.name;
}

export async function AsyncWrapped(text: string) {
  const mutation = startMutation();
  const todo = await (async () => mutation.addTodo({ text }))();
  return todo.author?.name;
}

export async function Destructured(text: string) {
  const mutation = startMutation();
  const [pending] = [mutation.addTodo({ text })];
  return (await pending).author?.name;
}

function authorOf(todo: Todo) {
  return todo.author?.name;
}

export function ThenByName(text: string) {
  const mutation = startMutation();
  return mutation.addTodo({ text }).then(authorOf);
}

export async function ForAwait(text: string) {
  const mutation = startMutation();
  for await (const todo of [mutation.addTodo({ text })]) return todo.author?.name;
  return undefined;
}

// Members every promise has, also by a constant key (QA13 #12).
export function ComputedThen(text: string) {
  const mutation = startMutation();
  const key = 'then';
  return mutation.addTodo({ text })[key](authorOf);
}

export function PromiseToString(text: string) {
  const mutation = startMutation();
  return mutation.addTodo({ text }).toString();
}

export function PromiseTag(text: string) {
  const mutation = startMutation();
  return mutation.addTodo({ text })[Symbol.toStringTag];
}

// A `Promise` of the project's is not the library's (QA13 #17): its `all` gives what it returns.
export function ShadowedPromise(text: string) {
  const mutation = startMutation();
  const Promise = {
    all(_pending: readonly PromiseLike<Todo>[]) {
      return { author: 'local author' };
    },
  };
  return Promise.all([mutation.addTodo({ text })]).author;
}
