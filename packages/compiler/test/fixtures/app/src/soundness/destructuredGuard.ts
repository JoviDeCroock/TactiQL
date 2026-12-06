import { startQuery } from '../graphql';

// A binding destructured from the query's own data has no value where the query
// starts: a guard on it cannot become a variable, so the field is fetched regardless.
export function FirstText(limit: number) {
  const [first] = startQuery().todos({ limit });
  if (!first) return null;
  return first.text;
}

export function FirstDone(limit: number) {
  const { todos: [first] = [] } = { todos: startQuery().todos({ limit }) };
  return first ? first.done : null;
}
