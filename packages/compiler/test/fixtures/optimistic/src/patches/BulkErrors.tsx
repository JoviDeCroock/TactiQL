import { startMutation, type Todo } from '../graphql';

// Typed patches the compiler cannot see the objects of.
export function BulkErrors({ todos }: { todos: Todo[] }) {
  const mutation = startMutation();
  const done = (todo: Todo) => ({ __typename: 'Todo' as const, id: todo.id, done: true });
  return [
    () => mutation.clearCompleted({ optimistic: todos.map(done) }),
    () => mutation.clearCompleted({ optimistic: todos.map((todo) => ({ id: todo.id, done: true })) }),
  ];
}
