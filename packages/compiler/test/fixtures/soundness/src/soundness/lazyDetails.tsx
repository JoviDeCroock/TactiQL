import type { Todo } from '../graphql';

// A component lazyParents.tsx loads with lazy() or dynamic(): its default export.
export default function LazyDetails({ todo }: { todo: Todo }) {
  return <p>{todo.text}</p>;
}
