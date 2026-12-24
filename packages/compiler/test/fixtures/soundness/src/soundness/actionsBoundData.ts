import { startMutation, startQuery, useAction, type Todo } from '../graphql';

// Data bound to an action's run with .bind(), and what .bind() returns only called: followed as the call it is.
function useRemove() {
  const mutation = startMutation();
  const [remove] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  return { remove };
}
export async function BoundData() {
  const todo = startQuery().todos({ limit: 2 })[1]!;
  const { remove } = useRemove();
  const go = remove.bind(null, todo);
  return go();
}
