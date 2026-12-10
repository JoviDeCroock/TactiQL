import { startQuery } from './graphql';

// Mounted by the runtime's patch scenarios (packages/runtime/test/patch.ts), as an app writes it.
export function CommentCount({ id }: { id: string }) {
  const query = startQuery();
  const ticket = query.ticket({ id });
  return ticket ? `${ticket.id} ${ticket.commentCount}` : '-';
}
