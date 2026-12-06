import { startMutation, startQuery, startSubscription } from '../graphql';

export async function twice(text: string) {
  const mutation = startMutation();
  return mutation.addTodo({ text: (await mutation.addTodo({ text })).text });
}

export function fromQuery() {
  const mutation = startMutation();
  return mutation.addTodo({ text: startQuery().todos({ limit: 1 })[0]?.text ?? '' });
}

export function Feed() {
  const subscription = startSubscription();
  return subscription.todoAdded({ authorId: startQuery().viewer?.id }, (_: string | undefined, todo) => todo.comments({ first: 2 })[0]?.body);
}
