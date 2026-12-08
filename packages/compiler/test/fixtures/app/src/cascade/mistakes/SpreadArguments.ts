import { signal } from '@preact/signals';
import { startQuery, startPages, startMutation, startSubscription, refetch, errorsOf, defineQuery, connect, type Todo, type Client } from '../../graphql';
export function SpreadArguments(params: Record<string, number>) {
  return startQuery().todos({ ...params })[0]?.text; // mistake
}
