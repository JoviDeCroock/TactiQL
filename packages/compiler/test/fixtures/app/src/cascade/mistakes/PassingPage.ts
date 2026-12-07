import { signal } from '@preact/signals';
import { startQuery, startPages, startMutation, startSubscription, refetch, errorsOf, defineQuery, connect, type Todo, type Client } from '../../graphql';
const view = (q: unknown) => q;
export function PassingPage() {
  return startPages((q) => view(q), () => null); // mistake
}
