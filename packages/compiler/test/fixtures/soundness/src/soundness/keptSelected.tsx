import { useState } from 'react';
import { startQuery, type Todo } from '../graphql';

// The owner's selection (feedback of Dec 11, #4): set and read in this component only, so it compiles.
export function Selected() {
  const todos = startQuery().todos({ limit: 3 });
  const [selected, setSelected] = useState<Todo | null>(null);
  return (
    <>
      {todos.map((todo) => <button key={todo.id} onClick={() => setSelected(todo)}>{todo.text}</button>)}
      {selected && <p>{selected.author?.name}</p>}
    </>
  );
}
