import { signal } from '@preact/signals';
import { startQuery, startPages, startMutation, startSubscription, refetch, errorsOf, defineQuery, connect, type Todo, type Client } from '../../graphql';
export function ChangedArgument(p: { n: number }) {
  const q = startQuery();
  p.n++; // mistake
  return q.todos({ limit: p.n })[0]?.text;
}
