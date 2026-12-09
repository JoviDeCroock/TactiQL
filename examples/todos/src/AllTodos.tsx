import { startPages } from './graphql';
import { TodoItem } from './TodoItem';

/**
 * Every todo, two at a time: each page is one request, and all of them stay current. It
 * polls: every 30 seconds each loaded page is asked for again (another tab's edits show).
 * Whatever failed, a page "Load more" asked for or a poll, `feed.error.during` says which and
 * "Retry" (`feed.retry()`) does it again; the poll goes on at its pace meanwhile.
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
      {feed.error ? (
        <p role="alert">
          {feed.error.during === 'page' ? 'Could not load more' : 'Could not refresh'}: {feed.error.message}{' '}
          <button onClick={() => feed.retry()}>Retry</button>
        </p>
      ) : (
        feed.hasMore && (
          <button disabled={feed.loading} onClick={() => feed.loadMore()}>
            {feed.loading ? 'Loading more…' : 'Load more'}
          </button>
        )
      )}
    </section>
  );
}
