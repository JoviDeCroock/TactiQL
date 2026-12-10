import { startMutation, startQuery, type Todo } from '../graphql';

type TodoPatch = { __typename: 'Todo'; id: string; done: boolean };
type RootPatch = { __typename: 'Query'; openCount: number };

// clearCompleted returns a scalar: its optimistic value and patch are one typed patch. Given as nothing is not given.
export function PatchUndefined({ todo, first, second }: { todo: Todo; first?: TodoPatch; second?: RootPatch }) {
  const query = startQuery();
  const mutation = startMutation();
  const done = todo.done;
  return [
    query.openCount,
    // QA #20: optimistic is undefined, the patch is all there is.
    () => mutation.clearCompleted({ optimistic: undefined, patch: { __typename: 'Query', openCount: 3 } }),
    // An optimistic value that may be nothing: not both for sure, each read.
    () => mutation.clearCompleted({ optimistic: done ? { __typename: 'Todo', id: todo.id, done: false } : undefined, patch: { __typename: 'Query', openCount: 4 } }),
    // The patch is undefined: the optimistic value is all there is.
    () => mutation.clearCompleted({ optimistic: { __typename: 'Todo', id: todo.id, done: true }, patch: undefined }),
    // Both from variables: each is refused as a variable, not as both.
    () => mutation.clearCompleted({ optimistic: first, patch: second }),
  ];
}
