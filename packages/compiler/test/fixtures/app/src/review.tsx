import { startQuery, type Todo } from './graphql';

// A binding that is reassigned reads from every value it is given.
export function Reassigned() {
  const q = startQuery();
  let t = q.todo({ id: '1' });
  t = q.todo({ id: '2' });
  return t?.text;
}

// Keys typed as string literals select the fields they name.
export function ComputedKeys(props: { wide: boolean }) {
  const q = startQuery();
  const key = 'name';
  const either = props.wide ? 'id' : 'text';
  const { [key]: name } = q.viewer!;
  return [q.viewer?.[key], name, q.todo({ id: '3' })?.[either]];
}

// Children are a prop like any other.
function Child({ children }: { children: Todo }) {
  return <i>{children.text}</i>;
}

export function WithChildren() {
  const q = startQuery();
  const todo = q.todo({ id: '5' });
  return todo && <Child>{todo}</Child>;
}

// A default parameter value is passed in when the caller passes nothing.
export function Defaults() {
  const q = startQuery();
  function row(t: Todo = q.todos()[0]!) {
    return t.done;
  }
  return row();
}

// Hoisted arguments are only evaluated when their guard holds.
export function Guarded(p: { opts?: { limit: number }; id?: string }) {
  const q = startQuery();
  const ids = p.opts ? q.todos({ limit: p.opts.limit }).map((t) => t.id) : [];
  const text = p.id ? q.todo({ id: p.id })?.text : undefined;
  return [ids, text];
}

// An early exit guards everything after it.
export function EarlyExit(p: { user?: { id: string } }) {
  const q = startQuery();
  if (!p.user) return null;
  return q.todo({ id: p.user.id })?.text;
}
