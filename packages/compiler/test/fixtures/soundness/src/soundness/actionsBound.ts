import { startMutation, startQuery, useAction, type Todo } from '../graphql';

// An action's run bound to another `this` is the same function: what it reads of the data is selected.
function useRemove() {
  const mutation = startMutation();
  const [remove] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  return { remove };
}
export async function Bound() {
  const todo = startQuery().todos({ limit: 2 })[1]!;
  const { remove } = useRemove();
  const go = remove.bind(null);
  return go(todo);
}
// What TACTIQL1055 says to write for data bound with it (actionsBoundData.ts).
export async function BoundAdvised() {
  const todo = startQuery().todos({ limit: 2 })[1]!;
  const { remove } = useRemove();
  const go = () => remove(todo);
  return go();
}
