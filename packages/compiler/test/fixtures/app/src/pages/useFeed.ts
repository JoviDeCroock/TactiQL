import { refetch, startPages, startQuery } from '../graphql';

// A hook that owns a paginated list: its callers' reads are selected on each page.
export function useTodoFeed(first: number) {
  return startPages(
    (query, offset = 0) => query.todos({ limit: first, offset }),
    (page, offset) => (page.length === first ? offset + first : undefined),
  );
}

export function useViewer() {
  const query = startQuery({ requestPolicy: 'cache-and-network' });
  return { viewer: query.viewer, refresh: () => refetch(query) };
}
