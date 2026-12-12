import { useState } from 'react';
import { startQuery, type Todo } from '../graphql';

function Picker({ todos, onPick }: { todos: readonly Todo[]; onPick: (todo: Todo) => void }) {
  return <>{todos.map((todo) => <button key={todo.id} onClick={() => onPick(todo)}>{todo.id}</button>)}</>;
}

// The setter is handed to a child: what is set there is out of sight here.
export function HandedOn() {
  const todos = startQuery().todos({ limit: 3 });
  const [selected, setSelected] = useState<Todo | null>(null);
  return (
    <>
      <Picker todos={todos} onPick={setSelected} />
      {selected && <p>{selected.text}</p>}
    </>
  );
}

// A value from somewhere the compiler cannot trace.
export function Parsed({ text }: { text: string }) {
  const todos = startQuery().todos({ limit: 3 });
  const [selected, setSelected] = useState<Todo | null>(todos[0] ?? null);
  return <p onClick={() => setSelected(JSON.parse(text) as Todo)}>{selected?.text}</p>;
}
