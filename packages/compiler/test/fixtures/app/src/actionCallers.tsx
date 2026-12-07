import { startQuery } from './graphql';
import { useRemoveTodo as useRemove } from './actionHooks';

export function Removable() {
  const { remove, pending } = useRemove();
  return startQuery().todos({ limit: 2 }).map((todo) => <button disabled={pending} onClick={() => remove(todo)}>{todo.text}</button>);
}
