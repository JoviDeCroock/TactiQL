import { startQuery, type Todo } from '../graphql';

// Lists in a container filled where the compiler does not follow them (review F8): the
// error names the container and the forms it follows.

export function FilledByIteration() {
  const m = new Map<string, Todo[]>([['a', []]]);
  const todos = startQuery().todos({ limit: 3 });
  for (const list of m.values()) list.push(todos[0]!);
  return [...m.values()].flat().map((todo) => todo.text);
}

export function FilledInCallback() {
  const rec: Record<string, Todo[]> = {};
  const todos = startQuery().todos({ limit: 3 });
  for (const todo of todos) rec[todo.id] = [];
  Object.values(rec).forEach((list) => list.push(todos[0]!));
  return Object.values(rec).flat().map((todo) => todo.text);
}
