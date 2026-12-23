import { createContext, useContext, useEffect, useState } from 'react';
import { create } from 'zustand';
import { atom, useAtomValue, useSetAtom, Provider as JotaiProvider } from 'jotai';
import { produce } from 'immer';
import { startQuery, type Todo } from '../graphql';
export { __React, __ReactDOM } from './_rt';

// zustand, the docs' first example: a store, the query's data put in it, read through a selector elsewhere.
interface TodoStore { todo: Todo | null; setTodo: (todo: Todo) => void }
const useTodoStore = create<TodoStore>()((set) => ({ todo: null, setTodo: (todo) => set({ todo }) }));
function StoreAuthor() {
  const name = useTodoStore((state) => state.todo?.author?.name);
  return <p>{name}</p>;
}
export function Zustand() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const setTodo = useTodoStore((state) => state.setTodo);
  useEffect(() => setTodo(todo), [todo, setTodo]);
  return <StoreAuthor />;
}

// zustand: a list put in the store, read whole by another component.
const useListStore = create<{ todos: readonly Todo[]; setTodos: (todos: readonly Todo[]) => void }>()((set) => ({ todos: [], setTodos: (todos) => set({ todos }) }));
function StoreList() {
  const todos = useListStore((state) => state.todos);
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
export function ZustandList() {
  const todos = startQuery().todos({ limit: 2 });
  const setTodos = useListStore((state) => state.setTodos);
  useEffect(() => setTodos(todos), [todos, setTodos]);
  return <StoreList />;
}

// zustand, set in the same render (store.setState) and read with getState in a handler.
export function ZustandGetState() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  useTodoStore.setState({ todo });
  return <button onClick={() => alert(useTodoStore.getState().todo?.tags.join(', '))}>{useTodoStore.getState().todo?.done ? 'x' : ''}</button>;
}

// jotai: an atom holding the query's data, set by one component and read by another.
const todoAtom = atom<Todo | null>(null);
function AtomText() {
  const todo = useAtomValue(todoAtom);
  return <p>{todo?.text}</p>;
}
function SetAtom({ todo }: { todo: Todo }) {
  const set = useSetAtom(todoAtom);
  useEffect(() => set(todo), [todo, set]);
  return null;
}
export function Jotai() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <JotaiProvider><SetAtom todo={todo} /><AtomText /></JotaiProvider>;
}

// immer: produce over the query's data, the result read.
export function Immer() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const next = produce(todo, (draft) => { draft.done = !draft.done; });
  return <p>{next.text} {next.done ? 'x' : ''}</p>;
}
export function ImmerState() {
  const todos = startQuery().todos({ limit: 2 });
  const [rows, setRows] = useState(todos);
  return <ul>{rows.map((todo, index) => <li key={todo.id} onClick={() => setRows(produce((draft) => { draft[index]!.done = true; }))}>{todo.author?.name}</li>)}</ul>;
}

// A React context of the app carrying the query's data.
const TodoContext = createContext<Todo | null>(null);
function ContextReader() {
  const todo = useContext(TodoContext);
  return <p>{todo?.author?.name}</p>;
}
export function Context() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <TodoContext.Provider value={todo}><ContextReader /></TodoContext.Provider>;
}
// A context with a provider component of the app and a hook.
const ListContext = createContext<readonly Todo[]>([]);
function useTodos() { return useContext(ListContext); }
function ListProvider({ todos, children }: { todos: readonly Todo[]; children: React.ReactNode }) {
  return <ListContext.Provider value={todos}>{children}</ListContext.Provider>;
}
function ListReader() {
  return <ul>{useTodos().map((todo) => <li key={todo.id}>{todo.tags.join(', ')}</li>)}</ul>;
}
export function ContextHook() {
  const todos = startQuery().todos({ limit: 2 });
  return <ListProvider todos={todos}><ListReader /></ListProvider>;
}

// immer's curried producer, made once and called with the query's data: what it returns is read (selected), and the call
// is refused with the one-call form (was: "render it where the data is passed to it", for a function no component).
const flipRows = produce((draft: Todo[]) => { draft.reverse(); });
export function ImmerCurried() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{flipRows(todos.slice()).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
