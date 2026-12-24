import { startMutation, startQuery, useAction, type Todo } from '../graphql';

// An action whose run takes its data as a rest parameter: one error, in the action, naming the call to change.
export async function Rest() {
  const todos = startQuery().todos({ limit: 3 });
  const mutation = startMutation();
  const [remove] = useAction(async (...list: Todo[]) => mutation.deleteTodo({ id: list.map((t) => (t.done ? t.id : '')).join() }, { refetch: false }));
  return remove(...todos);
}
export function RestItems() {
  const todos = startQuery().todos({ limit: 3 });
  const texts = (...list: Todo[]) => list.map((t) => t.text);
  return texts(todos[0]!, todos[1]!);
}
