import { startQuery } from './graphql';

// One field read with two codes: two links with arguments, each under its own response key.
export function ByCode() {
  const query = startQuery();
  const customer = query.activeCustomer;
  if (!customer) return 'guest';
  const first = customer.orderByCode({ code: 'A1' });
  const second = customer.orderByCode({ code: 'B1' });
  return `A1: ${first ? `${first.code} (${first.totalQuantity})` : 'none'}, B1: ${second?.code ?? 'none'}`;
}
