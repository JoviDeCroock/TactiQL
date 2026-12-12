import { useComputed } from '@preact/signals';
import { startQuery } from '../graphql';

// `tactiql print --fields`: a guard in a computed the component makes.
export function InComputed({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  const label = useComputed(() => (Date.now() > 0 ? todo?.text : ''));
  return <p>{label.value}</p>;
}
