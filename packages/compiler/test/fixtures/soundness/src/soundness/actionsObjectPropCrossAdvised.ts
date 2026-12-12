import { startQuery, type Todo } from '../graphql';
import { useRemove } from './actionsObjectPropHook';

// What TACTIQL1055 says to write for an object of actions passed whole (actionsObjectPropCross.ts): the action in an object written here.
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
  return menu({ todo, actions: { remove: removal.remove } });
}
export async function Held() {
  const todo = startQuery().todos({ limit: 2 })[1]!;
  const removal = useRemove();
  const props = { todo, actions: { remove: removal.remove } };
  return menu(props);
}
export async function Deep() {
  const todo = startQuery().todos({ limit: 2 })[1]!;
  const { remove } = useRemove();
  return deep({ todo, more: { actions: { remove } } });
}
export async function Called() {
  const todo = startQuery().todos({ limit: 2 })[1]!;
  return menu({ todo, actions: { remove: useActions().remove } });
}
