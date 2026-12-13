import { startQuery } from './graphql';

// The active order of each customer of a team: a link under a list's items.
export function Team() {
  const query = startQuery();
  return query.team.map((customer) => `${customer.name}: ${customer.activeOrder?.code ?? 'none'}`).join(', ');
}
