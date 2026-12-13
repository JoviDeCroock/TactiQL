import { startQuery } from '../graphql';

// The callback's arguments gathered by a rest parameter: the row by its index, selected.

function restRow<T, K extends keyof T>(xs: readonly T[], key: K) {
  return xs.map((...params) => params[0][key]);
}
export function RestArguments() {
  return restRow(startQuery().todos({ limit: 2 }), 'text');
}
function restPattern<T>(xs: readonly T[]) {
  return xs.map((...[x]) => (x as { text: string }).text);
}
export function RestPattern() {
  return restPattern(startQuery().todos({ limit: 2 }));
}
