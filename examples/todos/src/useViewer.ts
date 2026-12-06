import { startQuery } from './graphql';

/**
 * A hook that owns a query and hands its data out. Whatever each caller reads from the
 * result becomes part of this query, as a fragment the caller owns.
 */
export function useViewer() {
  return startQuery().viewer;
}
