import { refetch, startPages } from './graphql';

/** Every todo, three at a time (a refresh that fails is in `feed.error`, so its promise is dropped): the page parameter is an offset, 0 for the first page. Whatever failed shows its error, and "Retry" does it again. */
export function AllTodos() {
  const feed = startPages(
    (query, offset = 0) => query.todos({ limit: 3, offset }),
    (page, offset) => (page.length === 3 ? offset + 3 : undefined),
  );
  return (
    <section>
      <ol>
        {feed.pages.flat().map((todo) => (
          <li key={todo.id}>{todo.text}</li>
        ))}
      </ol>
      {feed.error ? (
        <p>
          {feed.error.during === 'page' ? 'Could not load more' : 'Could not refresh'}: {feed.error.message}{' '}
          <button onClick={() => feed.retry()}>Retry</button>
        </p>
      ) : (
        feed.hasMore && (
          <button disabled={feed.loading} onClick={() => feed.loadMore()}>
            {feed.loading ? 'Loading more…' : 'Load more'}
          </button>
        )
      )}{' '}
      <button onClick={() => void refetch(feed).catch(() => {})}>Refresh all</button>
    </section>
  );
}
