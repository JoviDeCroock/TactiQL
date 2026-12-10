import { startQuery, type Todo } from '../graphql';

// `map.forEach` of a const Map written out: every function it holds is called.
const qaEachFns = new Map([
  ['text', (todo: Todo) => todo.text],
  ['done', (todo: Todo) => String(todo.done)],
]);

export function EachValue() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const out: string[] = [];
  qaEachFns.forEach((read) => out.push(read(todo)));
  return out;
}
export function EachKeyed() {
  const todo = startQuery().todos({ limit: 2 })[0]!;
  const out: string[] = [];
  qaEachFns.forEach((read, key, map) => out.push(`${key}:${map.size}:${read(todo)}`));
  return out;
}
