import { startQuery, type Todo } from '../graphql';

const pushedDone = (todo: Todo) => String(todo.done);

// pushedFns.ts with each function written where the list is declared: followed.
const renders: ((todo: Todo) => string)[] = [(todo) => todo.author?.name ?? 'nobody', pushedDone];
export function ModuleList() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return renders.map((render) => render(todo));
}
export function LocalList() {
  const fns: ((todo: Todo) => string)[] = [(todo) => todo.author?.name ?? 'nobody'];
  const todo = startQuery().todos({ limit: 2 })[0]!;
  const out: string[] = [];
  for (const fn of fns) out.push(fn(todo));
  return out;
}
