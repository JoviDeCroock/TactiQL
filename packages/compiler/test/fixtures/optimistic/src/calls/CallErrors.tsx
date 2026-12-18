import { startMutation, type Todo } from '../graphql';

// Mutation calls whose arguments and options are not where they go.
export function CallErrors({ todo, todos }: { todo: Todo; todos: Todo[] }) {
  const mutation = startMutation();
  return [
    () => mutation.clearCompleted({}, { optimistic: todos.map((each) => ({ __typename: 'Todo' as const, id: each.id, done: false })) }),
    () => mutation.clearCompleted({ id: todo.id }),
    () => mutation.addTodo({ text: 'a' }, { refetch: false }, { context: {} }),
    () => mutation.updateTodo({ input: { id: todo.id }, optimistic: { id: todo.id, text: 'b' } }),
    () => mutation.addTodo({ text: 'a' }, { refetchQueries: ['Todo'] }),
    () => mutation.deleteTodo({ id: todo.id }, { optimistc: { __typename: 'Todo', id: todo.id, done: true } }),
    () => mutation.deleteTodo({ id: todo.id }, { optimsitc: { __typename: 'Todo', id: todo.id, done: true } }),
  ];
}
