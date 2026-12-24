import { startMutation, type Todo } from '../graphql';

// Mutation calls with their arguments and options where they go.
export function Calls({ todo, todos }: { todo: Todo; todos: Todo[] }) {
  const mutation = startMutation();
  return [
    () => mutation.clearCompleted({ refetch: false }),
    () => mutation.clearCompleted({ optimistic: todos.map((each) => ({ __typename: 'Todo' as const, id: each.id, done: false })) }),
    () => mutation.addTodo({ text: 'a' }),
    () => mutation.addTodo({ text: 'a' }, { refetch: false, context: { requestPolicy: 'network-only' } }),
    () => mutation.updateTodo({ input: { id: todo.id } }, { optimistic: { id: todo.id, text: 'b' } }),
  ];
}
