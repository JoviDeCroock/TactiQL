import { startMutation, startQuery, type Todo } from '../graphql';

type Options = { context?: { requestPolicy: 'network-only' }; patch?: { __typename: 'Query'; openCount: number } };

// A spread of mutation options beside a patch written in the call: what applies is decided by order.
export function PatchSpread({ todo, options, more }: { todo: Todo; options: Options; more: Options }) {
  const query = startQuery();
  const mutation = startMutation();
  // QA #24: a const object of this module, only spread: its properties are known.
  const known = { patch: { __typename: 'Query' as const, openCount: 2 } };
  const input = { id: todo.id, text: 'x' };
  return [
    query.openCount,
    // The patch written after the spread always wins: read.
    () => mutation.updateTodo({ input }, { ...options, patch: { __typename: 'Query', openCount: 3 } }),
    // Two spreads, then the patch: read.
    () => mutation.updateTodo({ input }, { ...options, ...more, patch: { __typename: 'Query', openCount: 4 } }),
    // The finding's program: a known object spread first, the patch after it: read.
    () => mutation.updateTodo({ input }, { ...known, patch: { __typename: 'Query', openCount: 5 } }),
    // A known object spread alone: its patch is read where it is spread.
    () => mutation.updateTodo({ input }, { ...known }),
    // A spread after the patch may replace it: refused.
    () => mutation.updateTodo({ input }, { patch: { __typename: 'Query', openCount: 6 }, ...options }),
    // Between two spreads, the second may replace it: refused once, for the second.
    () => mutation.updateTodo({ input }, { ...options, patch: { __typename: 'Query', openCount: 7 }, ...more }),
  ];
}
