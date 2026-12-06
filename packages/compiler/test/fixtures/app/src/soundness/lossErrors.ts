import { startQuery, type Todo } from '../graphql';
import { useRanked } from './lossSource';

// Reads that cannot be traced, each lost at a different kind of expression.

declare function sortBy(todos: readonly Todo[], key: string): Todo[];

export function Library() {
  const todos = startQuery().todos({ limit: 3 });
  const sorted = sortBy(todos, 'text');
  return sorted[0]!.text;
}

export function ArrayMethod() {
  const todos = startQuery().todos({ limit: 3 });
  return todos.with(0, todos[1]!)[0]!.text;
}

export function Cast() {
  const data: unknown = startQuery().todo({ id: '1' });
  return (data as Todo).text;
}

export function ThroughHook() {
  const { ranked } = useRanked();
  return ranked[0]!.done;
}
