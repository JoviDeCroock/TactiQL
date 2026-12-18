import type { Todo } from '../graphql';

// The export untypedTags.tsx imports under a name it does not have, and one whose value the checker types any (what a
// function declared to return any made): an export that is there.
export function TypedRow({ todo }: { todo: Todo }) {
  return <i>{todo.text}</i>;
}

declare function loose(): any;
export const AnyRow = loose();
