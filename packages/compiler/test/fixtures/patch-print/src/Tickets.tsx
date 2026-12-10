import { startQuery } from './graphql';

// Mounted by the runtime's patch scenarios (packages/runtime/test/patch.ts), as an app writes it.
export function Tickets() {
  const query = startQuery();
  return query.tickets.map((ticket) => `${ticket.id} ${ticket.subject} ${ticket.status}`).join(', ');
}
