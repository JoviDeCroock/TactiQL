import type { Todo } from '../graphql';

// The one export untypedTags.tsx imports under a name it does not have.
export function TypedRow({ todo }: { todo: Todo }) {
  return <i>{todo.text}</i>;
}
