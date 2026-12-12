import { useEffect } from 'react';
import { create, type StateCreator } from 'zustand';
import { devtools, persist, subscribeWithSelector } from 'zustand/middleware';
import { immer } from 'zustand/middleware/immer';
import { startQuery, type Todo } from '../graphql';

// Slices, middleware, setState, subscribe and getState: one diagnostic for each of the four stores.
interface TodoSlice { todos: readonly Todo[]; setTodos: (todos: readonly Todo[]) => void; add: (todo: Todo) => void }
const createTodoSlice: StateCreator<TodoSlice> = (set) => ({ todos: [], setTodos: (todos) => set({ todos }), add: (todo) => set((s) => ({ todos: [...s.todos, todo] })) });

const useSliced = create<TodoSlice>()((...a) => ({ ...createTodoSlice(...a) }));
const usePersisted = create<TodoSlice>()(devtools(persist((set) => ({ todos: [], setTodos: (todos) => set({ todos }), add: () => {} }), { name: 'todos' })));
const useSubscribed = create<TodoSlice>()(subscribeWithSelector((set) => ({ todos: [], setTodos: (todos) => set({ todos }), add: () => {} })));
const useImmer = create<TodoSlice>()(immer((set) => ({
  todos: [],
  setTodos: (todos) => set((state) => { state.todos = todos; }),
  add: (todo) => set((state) => { state.todos = [...state.todos, todo]; }),
})));

export function Loader() {
  const data = startQuery().todos({ limit: 3 });
  const setTodos = useSliced((s) => s.setTodos);
  useEffect(() => { setTodos(data); }, [data]);
  usePersisted.setState((state) => ({ todos: [...state.todos, ...data] }));
  useSubscribed.subscribe((state) => console.log(state.todos[0]?.text));
  useImmer.getState().add(data[0]!);
  const { todos } = useImmer();
  return <p>{usePersisted((s) => s.todos).map((todo) => todo.text).join()}{todos.map((todo) => todo.text).join()}</p>;
}
