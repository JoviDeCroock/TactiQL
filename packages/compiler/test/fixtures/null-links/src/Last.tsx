import { startQuery } from './graphql';

// The active order beside the last one placed: a link to an order, no list of them.
export function Last() {
  const query = startQuery();
  const customer = query.activeCustomer;
  if (!customer) return 'guest';
  const active = customer.activeOrder ? `${customer.activeOrder.code} (${customer.activeOrder.totalQuantity})` : 'no order';
  return `${active}; last ${customer.lastOrder?.code ?? 'none'}`;
}
