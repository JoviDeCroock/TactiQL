import { signal } from '@preact/signals';
import { startQuery, startPages, startMutation, startSubscription, refetch, errorsOf, defineQuery, connect, type Todo, type Client } from '../../graphql';
export function InlineDefinition() {
  return defineQuery((q) => q.viewer); // mistake
}
