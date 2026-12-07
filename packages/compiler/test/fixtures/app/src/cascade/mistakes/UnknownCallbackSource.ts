import { signal } from '@preact/signals';
import { startQuery, startPages, startMutation, startSubscription, refetch, errorsOf, defineQuery, connect, type Todo, type Client } from '../../graphql';
declare function getRows(): readonly Todo[];
export function UnknownCallbackSource() {
  const rows = getRows(); // mistake
  return rows.map((t) => [t.id, t.text]);
}
