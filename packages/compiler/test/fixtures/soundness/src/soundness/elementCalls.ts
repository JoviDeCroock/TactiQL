import { startQuery, type Todo } from '../graphql';

const elementDone = (todo: Todo) => String(todo.done);

// A local list nothing changes, whose item is called by its index: as `for (const fn of list) fn(todo)` calls each.
export function FirstItem() {
  const first: ((todo: Todo) => string)[] = [(todo) => todo.author?.name ?? 'nobody', elementDone];
  return first[0]!(startQuery().todos({ limit: 1 })[0]!);
}
export function ByIndex(index: number) {
  const byIndex: ((todo: Todo) => string)[] = [(todo) => todo.author?.name ?? 'nobody', elementDone];
  return byIndex[index]?.(startQuery().todos({ limit: 2 })[0]!) ?? 'none';
}
