import { startQuery, type Todo } from './graphql';

// Every way a binding can be given a value the compiler follows.
export function Rebound() {
  const q = startQuery();
  let first: Todo | undefined;
  let named: Todo | null | undefined;
  let looped: Todo | undefined;
  [first] = q.todos({ limit: 1 });
  ({ todo: named } = { todo: q.todo({ id: '9' }) });
  for (looped of q.todos({ limit: 2 })) break;
  let fallback = q.todo({ id: '10' });
  fallback ??= q.todo({ id: '11' });
  return [first?.text, named?.done, looped?.id, fallback?.author?.name];
}
