import { startQuery } from './graphql';

// Mounted by the runtime's patch scenarios (packages/runtime/test/patch.ts), as an app writes it.
export function OpenCount() {
  const query = startQuery();
  return `${query.openCount}`;
}
