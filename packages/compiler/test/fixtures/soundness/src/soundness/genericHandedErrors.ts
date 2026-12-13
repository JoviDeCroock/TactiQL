import { startQuery } from '../graphql';

// A generic helper that hands the data, in an object it makes, to a function of the app no type parameter follows it
// into: what that function reads is in no schema type there, so the call says it.

function readRow(value: { row: unknown }) {
  return (value.row as { text: string }).text;
}
function wrap<T>(xs: readonly T[]) {
  return readRow({ row: xs[0] });
}
export function HandedInBox() {
  return wrap(startQuery().todos({ limit: 2 }));
}
