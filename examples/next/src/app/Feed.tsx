'use client';
import { startPages } from '../graphql';

/** A feed, page by page, in a client component: it loads in the browser (a feed is no definition). */
export function Feed() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return (
    <section>
      <ol id="feed">{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.cursor}>{edge.node.text}</li>)}</ol>
      {/* A page that failed: the pages stay, the error shows, and loadMore() asks for it again. */}
      {feed.error && <p role="alert">Could not load more: {feed.error.message}</p>}
      {feed.hasMore && <button id="more" disabled={feed.loading} onClick={() => feed.loadMore()}>{feed.error ? 'Retry' : 'More'}</button>}
    </section>
  );
}
