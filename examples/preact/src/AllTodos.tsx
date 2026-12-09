import { refetch, startPages } from './graphql';

/** Every todo, three at a time: the page parameter is an offset, 0 for the first page. A page that fails shows its error, and the button retries it. */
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
      {feed.error && <p>Could not load more: {feed.error.message}</p>}
      {feed.hasMore && (
        <button disabled={feed.loading} onClick={() => feed.loadMore()}>
          {feed.loading ? 'Loading more…' : feed.error ? 'Retry' : 'Load more'}
        </button>
      )}{' '}
      <button onClick={() => refetch(feed)}>Refresh all</button>
    </section>
  );
}
