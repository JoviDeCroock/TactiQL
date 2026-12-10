import { startMutation, startQuery, useAction, type Todo } from '../graphql';

// A copy of schema data passed where a function takes the whole parameter: its fragment is spread on the data copied.
function done(t: Todo) {
  return [t.done, t.text];
}
function authorName(t: Todo) {
  return t.author?.name;
}
export function Copy() {
  const todo = startQuery().todos({ limit: 2 })[1]!;
  return done({ ...todo });
}
export function Override() {
  const todo = startQuery().todos({ limit: 2 })[1]!;
  return done({ ...todo, text: 'x' });
}
export function Nested() {
  const todo = startQuery().todos({ limit: 2 })[1]!;
  return authorName({ ...todo });
}
// An action's run called with a copy: what the action reads is selected on the data copied.
function useRemove() {
  const mutation = startMutation();
  const [remove] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }));
  return { remove };
}
export async function Action() {
  const todo = startQuery().todos({ limit: 2 })[1]!;
  const { remove } = useRemove();
  return remove({ ...todo });
}
