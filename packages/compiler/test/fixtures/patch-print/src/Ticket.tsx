import { startQuery } from './graphql';

// Mounted by the runtime's patch scenarios (packages/runtime/test/patch.ts), as an app writes it.
export function Ticket({ id }: { id: string }) {
  const query = startQuery();
  const ticket = query.ticket({ id });
  return ticket ? `${ticket.id} ${ticket.subject} ${ticket.status} ${ticket.assignee?.name ?? 'nobody'}` : '-';
}
