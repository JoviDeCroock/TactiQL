import { startQuery } from './graphql';
import { describeTodo } from './todo';

/** A plain function, as in a worker or a script: no components. */
export function viewerName() {
  const query = startQuery();
  return query.viewer?.name;
}

export function todoLines(limit: number) {
  const query = startQuery();
  return query.todos({ limit }).map((todo) => describeTodo(todo));
}
