import { startPages } from '../graphql';

/** Pages that hold an object of data, flattened with an array method. */
export function Feed() {
  const feed = startPages(
    (query, after: string | null = null) => ({ count: query.viewer?.name, connection: query.todoPages({ first: 2, after }) }),
    (page) => (page.connection.pageInfo.hasNextPage ? (page.connection.pageInfo.endCursor ?? undefined) : undefined),
  );
  const edges = feed.pages.flatMap((page) => page.connection.edges);
  return edges.map((edge) => edge.node.text);
}
