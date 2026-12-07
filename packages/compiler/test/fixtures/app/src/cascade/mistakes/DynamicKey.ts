import { signal } from '@preact/signals';
import { startQuery, startPages, startMutation, startSubscription, refetch, errorsOf, defineQuery, connect, type Todo, type Client } from '../../graphql';
export function DynamicKey(key: string) {
  const t = startQuery().todo({ id: 'x' })!;
  return t[key]; // mistake
}
