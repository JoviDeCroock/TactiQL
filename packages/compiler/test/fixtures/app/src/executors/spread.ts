import { startMutation, startSubscription } from '../graphql';

export async function addPair(pair: [{ text: string }], n: number) {
  const mutation = startMutation();
  const todo = await mutation.addTodo(...pair);
  return todo.comments({ first: n });
}

export function Ticks(rest: [{ pause: boolean }]) {
  const subscription = startSubscription();
  return subscription.tick(...rest);
}
