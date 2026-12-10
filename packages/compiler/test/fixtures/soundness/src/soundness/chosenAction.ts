import { startQuery, type Todo } from '../graphql';
import { useRename } from './chosenActionHook';

// A function chosen by ?: that runs an action of another module: one error, here, where the code to change is.
function text(todo: Todo) {
  return todo.text;
}
export function Chosen(flag: boolean) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const rename = useRename();
  const pick = flag ? text : (t: Todo) => rename(t, 'z');
  return pick(todo);
}
