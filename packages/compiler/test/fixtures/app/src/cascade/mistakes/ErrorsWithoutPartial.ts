import { signal } from '@preact/signals';
import { startQuery, startPages, startMutation, startSubscription, refetch, errorsOf, defineQuery, connect, type Todo, type Client } from '../../graphql';
export function ErrorsWithoutPartial() {
  const q = startQuery();
  return [q.viewer?.name, errorsOf(q)]; // mistake
}
