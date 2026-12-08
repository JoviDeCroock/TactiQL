import { startPages, startQuery, type Ticket } from './graphql';

// A row of a ticket, spread from a list (open) and from a ticket by id (anchored).
function TicketRow({ ticket }: { ticket: Ticket }) {
  return <li>{ticket.subject} {ticket.updatedAt}</li>;
}

export function Queue() {
  const tickets = startQuery().tickets({ status: 'OPEN' });
  return <ul>{tickets.map((ticket) => <TicketRow key={ticket.id} ticket={ticket} />)}</ul>;
}

export function Pinned({ id }: { id: string }) {
  const query = startQuery();
  const ticket = query.ticket({ id });
  const tickets = query.tickets({ status: 'CLOSED' });
  return (
    <ul>
      {ticket && <TicketRow ticket={ticket} />}
      {tickets.map((each) => <li key={each.id}>{each.assignee?.name}</li>)}
    </ul>
  );
}

// Under the anchored ticket: a list of members, an object without key fields, a link.
export function Watchers({ id }: { id: string }) {
  const ticket = startQuery().ticket({ id });
  return (
    <p>
      {ticket?.watchers.map((member) => member.name).join(', ')} {ticket?.address?.city} {ticket?.internalNote}
      {ticket?.assignee?.assignedTicket?.subject}
    </p>
  );
}

// Who is signed in, and the ticket assigned to them: a link from an object nothing anchors.
export function Assigned() {
  const viewer = startQuery().viewer;
  return <p>{viewer.name}: {viewer.assignedTicket?.subject}</p>;
}

// A feed of tickets.
export function TicketFeed() {
  const feed = startPages(
    (root, after: string | null = null) => root.ticketPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
  );
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.subject}</li>)}</ul>;
}

// An interface and a union.
export function Found({ id, text }: { id: string; text: string }) {
  const query = startQuery();
  const node = query.node({ id });
  const results = query.search({ text });
  return (
    <p>
      {node?.__typename === 'Ticket' ? node.subject : node?.__typename === 'Member' ? node.name : ''}
      {results.map((result) => (result.__typename === 'Ticket' ? result.status : result.company)).join(',')}
    </p>
  );
}
