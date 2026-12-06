import { startMutation } from './graphql';

export function addAndCount() {
  const mutation = startMutation();
  return async (text: string) => {
    const todo = await mutation.addTodo({ text });
    const first = todo.text.length;
    return todo.comments({ first }).length;
  };
}

export function stored() {
  const mutation = startMutation();
  const add = mutation.addTodo;
  return add;
}
