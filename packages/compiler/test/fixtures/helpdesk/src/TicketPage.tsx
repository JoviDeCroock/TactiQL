import { startMutation, startQuery } from './graphql';

// The ticket screen: one ticket by its id, its assignee and customer.
export function TicketPage({ id }: { id: string }) {
  const ticket = startQuery().ticket({ id });
  const mutation = startMutation();
  if (!ticket) return <p>none</p>;
  const close = () => mutation.setStatus({ id, status: 'CLOSED' });
  return (
    <section>
      <h1 id="subject">#{ticket.number} {ticket.subject} {ticket.status} {ticket.priority}</h1>
      <p id="assignee">{ticket.assignee?.name ?? '-'}</p>
      <p id="customer">{ticket.customer.name} ({ticket.customer.company})</p>
      <button id="close" onClick={close}>Close ticket</button>
    </section>
  );
}
