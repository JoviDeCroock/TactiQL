import { startQuery } from './graphql';

// The signed-in customer's order, under the customer: null until the first item goes in.
export function Account() {
  const query = startQuery();
  const customer = query.activeCustomer;
  if (!customer) return 'guest';
  return `${customer.name}: ${customer.activeOrder ? `${customer.activeOrder.code} (${customer.activeOrder.totalQuantity})` : 'no order'}`;
}
