import { startMutation, startQuery } from '../graphql';

// A const of a literal that nothing changes: read as if written in the call.
const QUIET = false;
const TODOS = ['Todo'] as const;
// One the module changes: decided when the call runs.
const GROWING: string[] = ['Todo'];
GROWING.push('User');

// What print says is asked again after a patch, for each refetch a call can give.
export function PatchRefetch({ refetch }: { refetch: false | readonly ('Todo' | 'User')[] }) {
  const query = startQuery();
  const mutation = startMutation();
  return [
    query.openCount,
    // QA #19: nothing is asked again; the patch shows until a later request answers.
    () => mutation.clearCompleted({ refetch: false, patch: { __typename: 'Query', openCount: 2 } }),
    // No type: nothing is asked again either.
    () => mutation.clearCompleted({ refetch: [], patch: { __typename: 'Query', openCount: 3 } }),
    // A type: only the queries that can hold a Todo.
    () => mutation.clearCompleted({ refetch: ['Todo'], patch: { __typename: 'Query', openCount: 4 } }),
    // A variable: decided when the call runs.
    () => mutation.clearCompleted({ refetch, patch: { __typename: 'Query', openCount: 5 } }),
    () => mutation.clearCompleted({ refetch: QUIET, patch: { __typename: 'Query', openCount: 6 } }),
    () => mutation.clearCompleted({ refetch: TODOS, patch: { __typename: 'Query', openCount: 7 } }),
    () => mutation.clearCompleted({ refetch: GROWING, patch: { __typename: 'Query', openCount: 8 } }),
  ];
}
