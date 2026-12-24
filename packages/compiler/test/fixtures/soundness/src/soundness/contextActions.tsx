import { createContext, type ReactNode, useContext } from 'react';
import { startMutation, startQuery, useAction, type Todo } from '../graphql';
import { Remove, TodoActions } from './contextActionsProvider';

// An action run through a context (AP-f 4): the provider holds `run` of useAction(fn), a reader
// calls it with a todo, and what `fn` reads of it is selected where it is called. Each reader
// is run with the guard on: without `done` or `text` selected it throws at the read.

// Provider and reader in one module.
const Local = createContext<(todo: Todo) => Promise<boolean | undefined>>(async () => undefined);
export function LocalProvider({ children }: { children: ReactNode }) {
  const mutation = startMutation();
  const [remove] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  return <Local value={remove}>{children}</Local>;
}
export async function LocalReader() {
  const remove = useContext(Local);
  return remove(startQuery().todos({ limit: 2 })[1]!);
}

// The provider in another module.
export async function OtherModule() {
  const remove = useContext(Remove);
  return remove(startQuery().todos({ limit: 2 })[1]!);
}

// An object of several actions: destructured, through a const, and called on the read itself.
export async function Destructured() {
  const { rename } = useContext(TodoActions)!;
  return rename(startQuery().todos({ limit: 2 })[1]!);
}
export async function ThroughConst() {
  const actions = useContext(TodoActions)!;
  return actions.remove(startQuery().todos({ limit: 2 })[1]!);
}
export async function OnTheRead() {
  return useContext(TodoActions)!.rename(startQuery().todos({ limit: 2 })[1]!);
}
