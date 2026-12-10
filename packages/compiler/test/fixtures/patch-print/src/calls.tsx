import { startMutation, startQuery, temporaryId } from './graphql';

// The mutation calls of the runtime's patch scenarios (packages/runtime/test/patch.ts), one per
// scenario, and the refetch a call can give. Each is printed with what is asked again after it.
export function Calls({ id, refetch }: { id: string; refetch: false | readonly 'Ticket'[] }) {
  const query = startQuery();
  const mutation = startMutation();
  const ticket = query.ticket({ id })!;
  return {
    alone: () => mutation.addComment({ ticket: id, text: 'second' }, { patch: { __typename: 'Ticket', id, commentCount: 2 } }),
    besideOptimistic: () => mutation.setStatus({ id, status: 'CLOSED' }, { optimistic: { id, status: 'CLOSED' }, patch: { __typename: 'Query', openCount: 1 } }),
    besideInsert: () => mutation.addComment({ ticket: id, text: 'second' }, {
      insert: { into: ticket.comments, value: { id: temporaryId(), text: 'second' }, at: 'end' },
      patch: { __typename: 'Ticket', id, commentCount: 2 },
    }),
    besideRemove: () => mutation.deleteTicket({ id }, { remove: { __typename: 'Ticket', id }, patch: { __typename: 'Query', openCount: 1 } }),
    list: () => mutation.closeAll({ patch: { __typename: 'Query', openCount: 0 } }),
    payload: () => mutation.setStatusPayload({ id, status: 'CLOSED' }, { patch: { __typename: 'Query', openCount: 1 } }),
    scalar: () => mutation.close({ id }, { patch: [{ __typename: 'Ticket', id, status: 'CLOSED' }, { __typename: 'Query', openCount: 1 }] }),
    carried: () => mutation.addCommentToTicket({ ticket: id, text: 'second' }, { patch: { __typename: 'Ticket', id, commentCount: 3 } }),
    refetchFalse: () => mutation.addComment({ ticket: id, text: 'second' }, { patch: { __typename: 'Ticket', id, commentCount: 5 }, refetch: false }),
    refetchNone: () => mutation.addComment({ ticket: id, text: 'second' }, { patch: { __typename: 'Ticket', id, commentCount: 5 }, refetch: [] }),
    refetchType: () => mutation.addComment({ ticket: id, text: 'second' }, { patch: [{ __typename: 'Ticket', id, commentCount: 2 }, { __typename: 'Query', openCount: 3 }], refetch: ['Ticket'] }),
    refetchVariable: () => mutation.addComment({ ticket: id, text: 'second' }, { patch: { __typename: 'Ticket', id, commentCount: 2 }, refetch }),
  };
}
