import { startMutation, useAction, type Todo } from './graphql';

// A hook of another module that hands back an action's run: its callers' todos get what it reads.
export function useRemoveTodo() {
  const mutation = startMutation();
  const [remove, pending] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  return { remove, pending };
}
