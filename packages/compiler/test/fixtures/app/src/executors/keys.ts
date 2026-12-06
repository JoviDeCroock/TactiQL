import { startSubscription } from '../graphql';

export function Ticks(props: { field: 'tick' | 'todoAdded' }) {
  const subscription = startSubscription();
  const todoAdded = 'tick';
  const fields = { latest: 'tick' } as const;
  return [
    subscription[todoAdded](),
    subscription[fields.latest](),
    subscription['todoAdded'](),
    subscription[props.field](),
  ];
}
