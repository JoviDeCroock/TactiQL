import { startMutation, useAction, type Todo } from '../graphql';

// The hook actionsObjectPropCross.ts passes the result of whole: in another module, which the compiler does not follow.
export function useRemove() {
  const mutation = startMutation();
  const [remove] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  return { remove };
}
