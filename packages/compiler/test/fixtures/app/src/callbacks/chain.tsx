import { startQuery, type Todo } from '../graphql';

declare function log(value: unknown): void;

function Leaf({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {
  return <li onClick={() => onSelect(todo)}>{todo.id}</li>;
}

// Passes the callback on as it got it, then through a rest spread.
function Middle({ todos, ...rest }: { todos: readonly Todo[]; onSelect: (todo: Todo) => void }) {
  return <ul>{todos.map((todo) => <Leaf key={todo.id} todo={todo} {...rest} />)}</ul>;
}

function Outer({ todos, onSelect }: { todos: readonly Todo[]; onSelect: (todo: Todo) => void }) {
  return <Middle todos={todos} onSelect={onSelect} />;
}

export function Chain() {
  const q = startQuery();
  return <Outer todos={q.todos({ limit: 2 })} onSelect={(todo) => log(todo.text)} />;
}
