import { startQuery, type Todo } from '../graphql';
import { useRemove } from './actionsObjectPropHook';

// The object a hook of another module returns its action in, passed whole where a function calls the action with data:
// followed into that module, which says what the object it returns holds (once an error: actionsObjectPropCrossAdvised.ts).
function menu({ todo, actions }: { todo: Todo; actions: { remove: (todo: Todo) => Promise<unknown> } }) {
  return actions.remove(todo);
}
function deep({ todo, more }: { todo: Todo; more: { actions: { remove: (todo: Todo) => Promise<unknown> } } }) {
  return more.actions.remove(todo);
}
function useActions() {
  return useRemove();
}
export async function Whole() {
  const todo = startQuery().todos({ limit: 2 })[1]!;
  const removal = useRemove();
  return menu({ todo, actions: removal });
}
export async function Held() {
  const todo = startQuery().todos({ limit: 2 })[1]!;
  const removal = useRemove();
  const props = { todo, actions: removal };
  return menu(props);
}
export async function Deep() {
  const todo = startQuery().todos({ limit: 2 })[1]!;
  const removal = useRemove();
  return deep({ todo, more: { actions: removal } });
}
export async function Called() {
  const todo = startQuery().todos({ limit: 2 })[1]!;
  return menu({ todo, actions: useActions() });
}
