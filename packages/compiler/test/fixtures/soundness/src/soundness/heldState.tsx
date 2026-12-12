import { useEffect, useState } from 'react';
import { startQuery, type Todo } from '../graphql';

// State set and read in one component (the owner's feedback of Dec 11, #4): one more name for the data it is given.

// Set from the query's list on a click; read when something is selected.
export function Selected({ show }: { show: boolean }) {
  const todos = startQuery().todos({ limit: 3 });
  const [selected, setSelected] = useState<Todo | null>(null);
  return (
    <>
      {todos.map((todo) => <button key={todo.id} onClick={() => setSelected(todo)}>{todo.text}</button>)}
      {show && selected && <p>{selected.author?.name}</p>}
      {show && todos[0]?.done ? 'done' : ''}
    </>
  );
}

// The updater form: what it returns, besides the state as it was.
export function Toggled() {
  const todos = startQuery().todos({ limit: 3 });
  const [selected, setSelected] = useState<Todo | null>(null);
  return (
    <>
      {todos.map((todo) => <button key={todo.id} onClick={() => setSelected((previous) => (previous?.id === todo.id ? null : todo))}>{todo.text}</button>)}
      {selected?.done ? 'done' : 'open'}
    </>
  );
}

// Initialized lazily from the query's data, and set from an effect with the setter as a dependency.
export function First() {
  const todos = startQuery().todos({ limit: 3 });
  const [first, setFirst] = useState(() => todos[0]);
  useEffect(() => setFirst(todos[todos.length - 1]), [todos, setFirst]);
  return <p>{first?.comments({ first: 2 }).length}</p>;
}

// A list kept in state, set from itself: what each todo is read for.
export function Reordered() {
  const [order, setOrder] = useState(startQuery().todos({ limit: 3 }));
  return (
    <ul>
      {order.map((todo) => <li key={todo.id}>{todo.text}</li>)}
      <button onClick={() => setOrder([...order].reverse())}>reverse</button>
    </ul>
  );
}

// Pages appended to state from the component's own query, whose variables change: each page holds
// what the query selects, so a read of the list goes to that query (startPages() keeps them current).
export function Accumulated() {
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState<Todo[]>([]);
  const todos = startQuery().todos({ limit: 10, offset });
  useEffect(() => setItems((previous) => [...previous, ...todos]), [todos]);
  return [items.map((todo) => todo.done), <button key="more" onClick={() => setOffset(offset + 10)} />];
}
