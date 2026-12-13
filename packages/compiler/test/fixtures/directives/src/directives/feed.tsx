import { startPages } from '../graphql';

/** A feed: each later page is a request of its own. */
export function Products() {
  const feed = startPages(
    (query, after: string | null = null) => query.products({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.title}</li>)}</ul>;
}
