import { create } from 'zustand';
import { startQuery, type Todo } from '../graphql';
export { __React, __ReactDOM } from './_rt';

interface TodoStore { todo: Todo | null; setTodo: (todo: Todo) => void }
const useOwnStore = create<TodoStore>()((set) => ({ todo: null, setTodo: (todo) => set({ todo }) }));
export function GetStateOnly() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  useOwnStore.setState({ todo });
  return <button onClick={() => alert(useOwnStore.getState().todo?.tags.join(', '))}>{useOwnStore.getState().todo?.done ? 'x' : ''}</button>;
}
const useOtherStore = create<TodoStore>()((set) => ({ todo: null, setTodo: (todo) => set({ todo }) }));
export function GetStateAction() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  useOtherStore.getState().setTodo(todo);
  return <p>{useOtherStore.getState().todo?.text}</p>;
}
