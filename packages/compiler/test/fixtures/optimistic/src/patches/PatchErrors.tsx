import { startMutation, type Todo } from '../graphql';

// What a patch cannot be.
export function PatchErrors({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const patch = { __typename: 'Todo' as const, id: todo.id, done: true };
  return [
    () => mutation.clearCompleted({ optimistic: { __typename: 'Todo', id: todo.id, done: true }, patch: { __typename: 'Todo', id: 'b', done: true } }),
    () => mutation.addTodo({ text: 'x' }, { patch }),
    () => mutation.addTodo({ text: 'x' }, { patch: { id: todo.id, done: true } }),
    () => mutation.addTodo({ text: 'x' }, { patch: { __typename: 'Todo', done: true } }),
    () => mutation.addTodo({ text: 'x' }, { patch: { __typename: 'Query', todos: [] } }),
    () => mutation.addTodo({ text: 'x' }, { patch: { __typename: 'Query', viewer: null } }),
    () => mutation.addTodo({ text: 'x' }, { patch: { __typename: 'Todo', id: todo.id, note: 'n' } }),
  ];
}
