import { startQuery, type Todo } from '../graphql';

// A key the call gives as a union of every field of the row, some of which hold an object: TACTIQL1013, naming the union.

function pick<T, K extends keyof T>(xs: readonly T[], key: K) {
  return xs.map((x) => x[key]);
}
export function AnyKey({ key }: { key: keyof Todo }) {
  return pick(startQuery().todos({ limit: 2 }), key);
}
