import { useState } from 'react';
import { startQuery } from '../graphql';

// A reorderable list kept in state: one diagnostic, at useState(...), for its reads and its setter.
export function Reorder() {
  const [order, setOrder] = useState(startQuery().todos({ limit: 3 }));
  return (
    <ul>
      {order.map((todo) => <li key={todo.id}>{todo.text}</li>)}
      <button onClick={() => setOrder([...order].reverse())}>reverse</button>
    </ul>
  );
}
