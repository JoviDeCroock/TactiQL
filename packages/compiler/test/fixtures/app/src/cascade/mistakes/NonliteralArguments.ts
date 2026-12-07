import { signal } from '@preact/signals';
import { startQuery, startPages, startMutation, startSubscription, refetch, errorsOf, defineQuery, connect, type Todo, type Client } from '../../graphql';
export function NonliteralArguments(params: { limit: number; title: string }) {
  return startQuery().todos(params)[0]?.text; // mistake
}
