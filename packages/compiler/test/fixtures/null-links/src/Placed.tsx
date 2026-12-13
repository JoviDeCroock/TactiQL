import { startQuery } from './graphql';

// A customer with an order placed before: the active order is null while the list holds one.
export function Placed() {
  const query = startQuery();
  const customer = query.activeCustomer;
  if (!customer) return 'guest';
  const active = customer.activeOrder ? `${customer.activeOrder.code} (${customer.activeOrder.totalQuantity})` : 'no order';
  return `${active}; orders ${customer.orders.map((order) => order.code).join(',')}`;
}
