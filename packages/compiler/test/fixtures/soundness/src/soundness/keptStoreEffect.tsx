import { useEffect } from 'react';
import { create } from 'zustand';
import { startQuery, type Todo } from '../graphql';

interface TodoStore {
  todos: readonly Todo[];
  setTodos: (todos: readonly Todo[]) => void;
}

// A store filled by an effect and read by another component: one diagnostic, at setTodos(todos).
export const useTodoStore = create<TodoStore>()((set) => ({
  todos: [],
  setTodos: (todos) => set({ todos }),
}));

export function TodoLoader() {
  const todos = startQuery().todos({ limit: 3 });
  const setTodos = useTodoStore((state) => state.setTodos);
  useEffect(() => setTodos(todos), [todos, setTodos]);
  return null;
}

function TodoRow({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}

export function TodoList() {
  const todos = useTodoStore((state) => state.todos);
  return <ul>{todos.map((todo) => <TodoRow todo={todo} />)}</ul>;
}
