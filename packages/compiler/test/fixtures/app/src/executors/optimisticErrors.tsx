import { startMutation } from '../graphql';

export function OptimisticErrors(id: string, todo: { id: string; done: boolean }, value: { id: string }) {
  const mutation = startMutation();
  const optimistic = { id, done: true };
  return [
    mutation.updateTodo({ input: { id } }, { optimistic: value }),
    mutation.updateTodo({ input: { id } }, { optimistic }),
    mutation.updateTodo({ input: { id } }, { optimistic: { ...todo, done: true } }),
    mutation.updateTodo({ input: { id } }, { optimistic: { done: true } }),
    mutation.pin({ id }, { optimistic: { id } }),
    mutation.pin({ id }, { optimistic: { __typename: 'TodoEdge', id } }),
    mutation.updateTodo({ input: { id } }, { optimistic: { id, comments: [] } }),
    mutation.addTodos({ texts: [] }, { optimistic: [] }),
    mutation.updateTodo({ input: { id } }, { optimistic: { id, author: { id, todos: [] } } }),
    mutation.clearCompleted({ optimistic: 1 }),
    mutation.updateTodo({ input: { id } }, { optimistic: { id, isDone: true } }),
  ];
}
