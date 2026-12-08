import { refetch, startPages } from './graphql';
import { TodoItem } from './TodoItem';

/**
 * Every todo, two at a time: each page is one request, and all of them stay current. It
 * polls: every 30 seconds each loaded page is asked for again (another tab's edits show).
 * `feed.error` is either failure: a page that failed loads with "Load more" again; a poll that
 * failed is asked again by the next tick, or now by "Refresh all" (`refetch(feed)`).
 */
export function AllTodos() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
    { pollInterval: 30_000 },
  );
  return (
    <section>
      <ul>
        {feed.pages
          .flatMap((page) => page.edges)
          .map((edge) => (
            <li key={edge.cursor}>
              <TodoItem todo={edge.node} />
            </li>
          ))}
      </ul>
      {feed.error && <p>Could not load more: {feed.error.message}</p>}
      {feed.hasMore && (
        <button disabled={feed.loading} onClick={() => feed.loadMore()}>
          {feed.loading ? 'Loading more…' : 'Load more'}
        </button>
      )}{' '}
      <button onClick={() => refetch(feed)}>Refresh all</button>
    </section>
  );
}
