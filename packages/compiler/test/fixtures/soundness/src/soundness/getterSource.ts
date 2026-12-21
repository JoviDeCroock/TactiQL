import { startQuery } from '../graphql';

export function queryRow(): unknown {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return { text: todo.text };
}

export function queryPair(): { shown: unknown; other: unknown } {
  const todo = startQuery().todos({ limit: 2 })[0]!;
  return { shown: { text: todo.text }, other: todo };
}
