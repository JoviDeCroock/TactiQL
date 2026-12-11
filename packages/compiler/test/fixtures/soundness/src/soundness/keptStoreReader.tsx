import { useTodoStore } from './keptStoreEffect';

// keptStoreEffect's store read in another module: its own diagnostic, naming the store.
export function Reader() {
  const todos = useTodoStore((state) => state.todos);
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
