import { startMutation, startQuery } from '../graphql';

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
  ];
}
