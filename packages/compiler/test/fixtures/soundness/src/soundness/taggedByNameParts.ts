import { startQuery, type Todo } from '../graphql';

// A tag of another module that starts its own query, for taggedByName.ts: what its callers read is added to it.
export function lastTodo(strings: TemplateStringsArray): Todo {
  return startQuery().todos({ limit: 2 })[1]!;
}
