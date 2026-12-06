import { startQuery, type Todo } from '../graphql';

// Owns its query and hands each todo to whoever renders it: what callers read is fetched here.
export function Picker({ onPick }: { onPick: (todo: Todo) => void }) {
  const q = startQuery();
  return q.todos({ limit: 5 }).map((todo) => <button key={todo.id} onClick={() => onPick(todo)}>{todo.text}</button>);
}
