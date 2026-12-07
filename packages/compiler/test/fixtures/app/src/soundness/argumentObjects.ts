import { startQuery } from '../graphql';

type Paging = { limit: number; offset?: number };

// An arguments object under a guard: each member is computed under the guard where the query
// starts, so a missing object throws nothing there.
export function Conditional(paging?: Paging) {
  const q = startQuery();
  return paging ? q.todos(paging).map((todo) => todo.id) : 'none';
}

export function AfterReturn(ref: { id: string } | null) {
  const q = startQuery();
  if (!ref) return 'none';
  return q.todo(ref)?.text ?? null;
}

export function PropOfProps(props: { paging?: Paging }) {
  const q = startQuery();
  return props.paging && q.todos(props.paging).length;
}
