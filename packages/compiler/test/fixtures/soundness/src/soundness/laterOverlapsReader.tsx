import type { Todo } from '../graphql';

export function Immediate({ todo }: { todo: Todo }) {
  return <b>{todo.text}</b>;
}
