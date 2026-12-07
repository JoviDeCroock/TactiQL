import { startQuery, type Todo } from '../graphql';
import { fillAll } from './groupingHelpers';

// Lists of a container filled where the compiler does not follow them (review F8, AP-f 1):
// the error names the container and where it goes.

function fill(list: Todo[]) {
  list.push(startQuery().todo({ id: '3' })!);
}

export function FilledByNamedCallback() {
  const m = new Map<string, Todo[]>([['a', []]]);
  m.forEach(fill);
  return [...m.values()].flat().map((todo) => todo.text);
}

function addOwn(rec: Record<string, Todo[]>) {
  (rec.own ??= []).push(startQuery().todo({ id: '3' })!);
}

export function FilledByHelperOwnData() {
  const rec: Record<string, Todo[]> = {};
  for (const todo of startQuery().todos({ limit: 3 })) rec[todo.id] = [todo];
  addOwn(rec);
  return Object.values(rec).flat().map((todo) => todo.text);
}

export function FilledInAnotherModule() {
  const m = new Map<string, Todo[]>();
  for (const todo of startQuery().todos({ limit: 3 })) m.set(todo.id, [todo]);
  fillAll(m);
  return [...m.values()].flat().map((todo) => todo.text);
}
