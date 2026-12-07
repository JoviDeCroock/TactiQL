import { signal } from '@preact/signals';
import { startQuery, startPages, startMutation, startSubscription, refetch, errorsOf, defineQuery, connect, type Todo, type Client } from '../../graphql';
export function PageNoRead() {
  return startPages((_q) => 'local', () => null); // mistake
}
