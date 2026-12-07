import { signal } from '@preact/signals';
import { startQuery, startPages, startMutation, startSubscription, refetch, errorsOf, defineQuery, connect, type Todo, type Client } from '../../graphql';
declare function load(): Todo;
export function OpaqueCall() {
  const item = load(); // mistake
  return item.text + item.id;
}
