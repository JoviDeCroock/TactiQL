import { useRef } from 'react';
import { startQuery, type Todo } from '../graphql';

function keepFirst(ref: { current: Todo | null }, todos: readonly Todo[]) {
  ref.current = todos[0] ?? null;
}

// The ref is handed to a function: what is assigned there is out of sight here.
export function RefHandedOn() {
  const todos = startQuery().todos({ limit: 3 });
  const kept = useRef<Todo | null>(null);
  keepFirst(kept, todos);
  return <p onClick={() => alert(kept.current?.text)}>{todos.length}</p>;
}

// What the ref holds is changed in place, not replaced.
export function RefPushed() {
  const todos = startQuery().todos({ limit: 3 });
  const pushed = useRef<Todo[]>([]);
  return (
    <>
      {todos.map((todo) => <button key={todo.id} onClick={() => pushed.current.push(todo)}>{todo.id}</button>)}
      <p onClick={() => alert(pushed.current.map((todo) => todo.text))}>pushed</p>
    </>
  );
}

// A value from somewhere the compiler cannot trace.
export function RefParsed({ text }: { text: string }) {
  const todos = startQuery().todos({ limit: 3 });
  const parsed = useRef<Todo | null>(todos[0] ?? null);
  return <p onClick={() => { parsed.current = JSON.parse(text) as Todo; }}>{parsed.current?.text}</p>;
}

// A list it holds under another name: what is pushed there is out of sight.
export function RefAliased() {
  const todos = startQuery().todos({ limit: 3 });
  const aliased = useRef([...todos]);
  const add = (todo: Todo) => {
    const rows = aliased.current;
    rows.push(todo);
  };
  return <p onClick={() => todos[0] && add(todos[0])}>{aliased.current.map((todo) => todo.text)}</p>;
}
