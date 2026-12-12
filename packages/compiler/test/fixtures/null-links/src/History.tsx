import { startQuery } from './graphql';

// The customer's orders: an empty list until the first item goes in.
export function History() {
  const query = startQuery();
  const orders = query.activeCustomer?.orders ?? [];
  return `orders: ${orders.map((order) => order.code).join(',') || 'none'}`;
}
