import { startSubscription } from '../graphql';

export function Texts() {
  const subscription = startSubscription();
  return subscription.todoAdded<readonly string[]>({ authorId: 'a' }, (all = [], todo) => [...all, todo.text]);
}
