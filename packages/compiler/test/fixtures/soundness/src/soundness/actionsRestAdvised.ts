import { startMutation, startQuery, useAction, type Todo } from '../graphql';

// What TACTIQL1001 says to write for a rest parameter (actionsRest.ts): the list as one parameter.
export async function Rest() {
  const todos = startQuery().todos({ limit: 3 });
  const mutation = startMutation();
  const [remove] = useAction(async (list: readonly Todo[]) => mutation.deleteTodo({ id: list.map((t) => (t.done ? t.id : '')).join() }, { refetch: false }));
  return remove(todos);
}
export function RestItems() {
  const todos = startQuery().todos({ limit: 3 });
  const texts = (list: readonly Todo[]) => list.map((t) => t.text);
  return texts([todos[0]!, todos[1]!]);
}
