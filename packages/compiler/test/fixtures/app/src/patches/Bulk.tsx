import { startMutation, type Todo } from '../graphql';

// A mutation that returns a scalar changes many objects at once: a list of typed literals
// made with map, filter(...).map or flatMap; an empty list changes nothing.
export function Bulk({ todos, picked }: { todos: Todo[]; picked: string[] }) {
  const mutation = startMutation();
  return [
    () => mutation.clearCompleted({ optimistic: todos.map((todo) => ({ __typename: 'Todo' as const, id: todo.id, done: true })) }),
    () => mutation.clearCompleted({ optimistic: todos.filter((todo) => !todo.done).map((todo) => ({ __typename: 'Todo', id: todo.id, text: `${todo.text}!` })) }),
    () => mutation.clearCompleted({ optimistic: picked.flatMap((id) => [{ __typename: 'Todo' as const, id, done: false }]) }),
    () => mutation.clearCompleted({ optimistic: [] }),
    () => mutation.clearCompleted({ optimistic: [...todos.map((todo) => ({ __typename: 'Todo' as const, id: todo.id, done: true })), { __typename: 'Todo', id: 'last', done: false }] }),
  ];
}
