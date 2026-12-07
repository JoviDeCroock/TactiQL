import { signal } from '@preact/signals';
import { startQuery, startPages, startMutation, startSubscription, refetch, errorsOf, defineQuery, connect, type Todo, type Client } from '../../graphql';
export function CallArgument(n: string) {
  return startQuery().todos({ limit: Number(n) })[0]?.text; // mistake
}
