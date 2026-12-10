import { startQuery, type Todo } from '../graphql';

const pushedDone = (todo: Todo) => String(todo.done);

// Functions a list is given with push, then called.
const renders: ((todo: Todo) => string)[] = [];
renders.push((todo) => todo.author?.name ?? 'nobody');
renders.push(pushedDone);
export function ModuleList() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return renders.map((render) => render(todo));
}
export function LocalList() {
  const fns: ((todo: Todo) => string)[] = [];
  fns.push((todo) => todo.author?.name ?? 'nobody');
  const todo = startQuery().todos({ limit: 2 })[0]!;
  return fns[0]!(todo);
}
export function LocalLoop() {
  const fns: Array<(todo: Todo) => string> = [pushedDone];
  fns.push((todo) => todo.author?.name ?? 'nobody');
  const todo = startQuery().todos({ limit: 3 })[0]!;
  const out: string[] = [];
  for (const fn of fns) out.push(fn(todo));
  return out;
}
