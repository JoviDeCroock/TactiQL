import { startQuery, type Todo } from '../graphql';
import { qaInlineFns } from './qa8MapInline';

export function Get() {
  return qaInlineFns.get('text')!(startQuery().todos({ limit: 1 })[0]!);
}
export function GetDone() {
  return qaInlineFns.get('done')!(startQuery().todos({ limit: 2 })[0]!);
}
export function Iterated() {
  const todo = startQuery().todos({ limit: 3 })[0]!;
  const out: string[] = [];
  for (const [, fn] of qaInlineFns) out.push(fn(todo));
  return out;
}
// One of this module.
const qaLocalFns = new Map([['author', (todo: Todo) => todo.author?.name ?? 'nobody']]);
export function Local() {
  return qaLocalFns.get('author')!(startQuery().todos({ limit: 4 })[0]!);
}
