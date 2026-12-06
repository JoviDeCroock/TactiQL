import { refetch, startPages } from './graphql';
import { TodoItem } from './TodoItem';

/** Every todo, two at a time: each page is one request, and all of them stay current. */
export function AllTodos() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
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
