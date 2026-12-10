import { startQuery, type Todo } from '../graphql';

function pick<T>(fallback: T, make: () => T): T {
  return make();
}

// The function passed may return any todo: what is read from the result cannot be fetched.
export function Unseen(make: () => Todo) {
  const q = startQuery();
  return pick(q.todo({ id: '1' })!, make).text;
}
