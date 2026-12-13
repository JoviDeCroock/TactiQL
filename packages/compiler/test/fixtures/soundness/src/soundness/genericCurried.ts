import { startQuery } from '../graphql';

// A function returned by another, reading by the key the outer call was given: what the outer calls pass is selected,
// handed to map with a parameter typed with the key's type parameter, or called with the row.

function by<K extends string>(key: K) {
  return (x: Record<K, unknown>) => x[key];
}
export function ByKey() {
  return startQuery().todos({ limit: 2 }).map(by('text'));
}
function propOf<K extends PropertyKey>(key: K) {
  return <T extends Record<K, unknown>>(x: T) => x[key];
}
export function CalledWithRow() {
  const read = propOf('done');
  const todo = startQuery().todo({ id: 'a' })!;
  return read(todo);
}
