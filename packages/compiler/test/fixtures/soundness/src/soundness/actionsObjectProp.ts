import { startMutation, startQuery, useAction, type Todo } from '../graphql';

// An object holding an action, passed whole where a function calls the action with data: followed through an argument's
// property, a const, an object nested deeper and a hook returning it (of another module: actionsObjectPropCross.ts).
function menu({ todo, actions }: { todo: Todo; actions: { remove: (todo: Todo) => Promise<unknown> } }) {
  return actions.remove(todo);
}
function deep({ todo, more }: { todo: Todo; more: { actions: { remove: (todo: Todo) => Promise<unknown> } } }) {
  return more.actions.remove(todo);
}
function useRemove() {
  const mutation = startMutation();
  const [remove] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  return { remove };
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
