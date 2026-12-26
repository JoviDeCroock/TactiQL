import { startSubscription, type Todo } from '../../graphql';
declare function reducer(prev: number | undefined, event: Todo): number;
export function SubscriptionReducer() {
  return startSubscription().todoAdded({}, reducer); // mistake
}
