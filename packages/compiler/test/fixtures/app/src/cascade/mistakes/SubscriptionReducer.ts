import { signal } from '@preact/signals';
import { startQuery, startPages, startMutation, startSubscription, refetch, errorsOf, defineQuery, connect, type Todo, type Client } from '../../graphql';
declare function reducer(prev: number | undefined, event: Todo): number;
export function SubscriptionReducer() {
  return startSubscription().todoAdded({}, reducer); // mistake
}
