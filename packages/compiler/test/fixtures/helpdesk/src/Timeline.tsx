import { startQuery } from './graphql';

// The ticket's timeline: a field with arguments on the ticket.
export function Timeline({ id }: { id: string }) {
  const ticket = startQuery().ticket({ id });
  return <ol id="timeline">{ticket?.timeline({ first: 100 }).map((event) => <li key={event.id}>{event.text}</li>)}</ol>;
}
