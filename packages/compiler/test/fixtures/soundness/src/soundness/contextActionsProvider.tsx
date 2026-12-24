import { createContext, type ReactNode, useMemo } from 'react';
import { startMutation, useAction, type Todo } from '../graphql';

// Actions provided in a context, read in another module (contextActions.tsx).

export const Remove = createContext<(todo: Todo) => Promise<boolean | undefined>>(async () => undefined);

export const TodoActions = createContext<{ remove: (todo: Todo) => Promise<boolean | undefined>; rename: (todo: Todo) => Promise<boolean | undefined> } | null>(null);

export function RemoveProvider({ children }: { children: ReactNode }) {
  const mutation = startMutation();
  const [remove] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  return <Remove value={remove}>{children}</Remove>;
}

export function ActionsProvider({ children }: { children: ReactNode }) {
  const mutation = startMutation();
  const [remove] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  const [rename] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.text }, { refetch: false }));
  const actions = useMemo(() => ({ remove, rename }), [remove, rename]);
  return <TodoActions.Provider value={actions}>{children}</TodoActions.Provider>;
}
