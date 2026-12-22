import { startQuery } from '../graphql';

export function queryRow(limit = 1): unknown {
  const todo = startQuery().todos({ limit })[0]!;
  return { text: todo.text };
}

export async function queryLater(): Promise<unknown> {
  return queryRow();
}

export function queryPair(): { shown: unknown; other: unknown } {
  const todo = startQuery().todos({ limit: 2 })[0]!;
  return { shown: { text: todo.text }, other: todo };
}

export function queryNested() {
  const pair = queryPair();
  return { pair };
}

const source = { row(): unknown { return queryRow(); } };
export const { row: pickedRow } = source;
