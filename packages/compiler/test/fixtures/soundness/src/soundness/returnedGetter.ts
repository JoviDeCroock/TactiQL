import { startQuery } from '../graphql';

// A `const` holding either of two functions that return their own query's data: what is
// read from its result is selected in both queries.
const first = () => startQuery().todos({ limit: 1 })[0]!;
const second = () => startQuery().todos({ limit: 2 })[1]!;

export function ConditionalGetter(big: boolean) {
  const get = big ? first : second;
  return get().text;
}
