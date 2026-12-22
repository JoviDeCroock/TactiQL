import { useEffect, useRef } from 'react';
import { startQuery, type Todo } from '../graphql';

// A ref set and read in one component: one more name for the data it is given, as state is.

// Set on a click; read when something is shown.
export function RefPicked({ show }: { show: boolean }) {
  const todos = startQuery().todos({ limit: 3 });
  const picked = useRef<Todo | null>(null);
  return (
    <>
      {todos.map((todo) => <button key={todo.id} onClick={() => { picked.current = todo; }}>{todo.text}</button>)}
      <button onClick={() => alert(picked.current?.author?.name)}>who</button>
      {show && todos[0]?.done ? 'done' : ''}
    </>
  );
}

// Made with the query's data and set from an effect that lists the ref as a dependency; read under a condition.
export function RefLast({ show }: { show: boolean }) {
  const todos = startQuery().todos({ limit: 3 });
  const last = useRef(todos[0]);
  useEffect(() => {
    last.current = todos[todos.length - 1];
  }, [todos, last]);
  return <p>{show && last.current?.comments({ first: 2 }).length}</p>;
}

// A list set from itself.
export function RefSeen() {
  const todos = startQuery().todos({ limit: 3 });
  const seen = useRef<readonly Todo[]>([]);
  useEffect(() => {
    seen.current = [...seen.current, ...todos];
  }, [todos]);
  return <button onClick={() => alert(seen.current.filter((todo) => todo.done).length)}>done</button>;
}

// Filled once, when it is empty: a test of the ref (`!latest.current`, `typeof`) reads it, it does not change it.
export function RefLazy() {
  const todos = startQuery().todos({ limit: 3 });
  const latest = useRef<Todo | null>(null);
  if (!latest.current) latest.current = todos[0] ?? null;
  return <p>{typeof latest.current === 'object' && latest.current?.author?.name}</p>;
}
