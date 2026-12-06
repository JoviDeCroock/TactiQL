import { startMutation, startSubscription, type Todo } from '../graphql';

// Hooks that return what a mutation or subscription gives: each caller's reads are
// merged into the hook's operation.
export function useLatest(authorId: string) {
  const subscription = startSubscription();
  return subscription.todoAdded({ authorId });
}

export function useAll(authorId: string) {
  const subscription = startSubscription();
  return subscription.todoAdded({ authorId }, (all: Todo[] = [], todo) => [...all, todo]);
}

export function useAddTodo() {
  const mutation = startMutation();
  return (text: string) => mutation.addTodo({ text });
}

export function useActions() {
  const mutation = startMutation();
  return {
    add: (text: string) => mutation.addTodo({ text }),
    update: async (id: string) => mutation.updateTodo({ input: { id } }),
  };
}

export function Latest(id: string) {
  return useLatest(id)?.text;
}

export function All(id: string) {
  return useAll(id)?.map((todo) => todo.done);
}

export async function Add() {
  const add = useAddTodo();
  return (await add('x')).id;
}

export async function Actions() {
  const { add, update } = useActions();
  const added = await add('y');
  const updated = await update('1');
  return [added.text, updated?.done];
}
