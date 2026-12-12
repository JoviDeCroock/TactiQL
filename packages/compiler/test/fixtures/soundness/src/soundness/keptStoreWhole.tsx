import { create } from 'zustand';
import { startQuery, type Todo } from '../graphql';

// The whole store taken, and its action called in render: one diagnostic, at store.setTodos(todos).
const useTodoStore = create<{ todos: readonly Todo[]; setTodos: (todos: readonly Todo[]) => void }>((set) => ({
  todos: [],
  setTodos: (todos) => set({ todos }),
}));

export function Todos() {
  const todos = startQuery().todos({ limit: 3 });
  const store = useTodoStore();
  store.setTodos(todos);
  return <ul>{store.todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
