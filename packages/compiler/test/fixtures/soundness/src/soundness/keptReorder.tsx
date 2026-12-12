import { useState } from 'react';
import { startQuery } from '../graphql';

// A reorderable list kept in state, set from itself in this component only: it compiles.
export function Reorder() {
  const [order, setOrder] = useState(startQuery().todos({ limit: 3 }));
  return (
    <ul>
      {order.map((todo) => <li key={todo.id}>{todo.text}</li>)}
      <button onClick={() => setOrder([...order].reverse())}>reverse</button>
    </ul>
  );
}
