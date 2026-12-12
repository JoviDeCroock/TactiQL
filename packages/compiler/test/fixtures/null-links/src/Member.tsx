import { startQuery } from './graphql';

// Who is signed in, an interface: the active order is read under its Customer member.
export function Member() {
  const query = startQuery();
  const me = query.me;
  if (me?.__typename !== 'Customer') return 'guest';
  return `${me.name}: ${me.activeOrder ? `${me.activeOrder.code} (${me.activeOrder.totalQuantity})` : 'no order'}`;
}
