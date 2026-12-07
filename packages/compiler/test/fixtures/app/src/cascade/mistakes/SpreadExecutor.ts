import { signal } from '@preact/signals';
import { startQuery, startPages, startMutation, startSubscription, refetch, errorsOf, defineQuery, connect, type Todo, type Client } from '../../graphql';
export function SpreadExecutor() {
  const m = startMutation();
  return m.addTodo(...([{ text: 'x' }] as const)); // mistake
}
