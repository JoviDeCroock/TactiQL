import { startQuery } from './graphql';

// The cart in a storefront's header: a guest has no order until the first item goes in.
export function Header() {
  const query = startQuery();
  return `Cart (${query.activeOrder?.totalQuantity ?? 0})`;
}
