import type { FormEvent } from 'react';
import { refetch, startMutation, startPages, startQuery, temporaryId } from './graphql';
import { TodoItem } from './TodoItem';

/**
 * Every todo, two at a time: each page is one request, and all of them stay current. It
 * polls: every 30 seconds each loaded page is asked for again (another tab's edits show).
 * `feed.error` is either failure: a page that failed loads with "Load more" again; a poll that
 * failed is asked again by the next tick, or now by "Refresh all" (`refetch(feed)`).
 * A todo added here shows at the start of this feed at once (`insert: { into: feed }`), and
 * one deleted here leaves it at once (`remove: { from: feed }`); other lists wait for the server.
 * `stableUnder`: a todo's status does not move it in or out of the feed (it is every todo,
 * oldest first), so a toggle patches the pages in place instead of asking each one again.
 */
export function AllTodos() {
  const query = startQuery();
  const mutation = startMutation();
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
    { pollInterval: 30_000, stableUnder: ['status'] },
  );

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const text = String(new FormData(form).get('text')).trim();
    form.reset();
    // Every field the feed's rows read: the viewer is the author of what they add.
    void mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text, status: 'OPEN', author: query.viewer } } });
  }

  return (
    <section>
      <ul>
        {feed.pages
          .flatMap((page) => page.edges)
          .map((edge) => (
            <li key={edge.cursor}>
              <TodoItem todo={edge.node} />{' '}
              <button onClick={() => void mutation.deleteTodo({ id: edge.node.id }, { remove: { from: feed, value: edge.node } })}>Remove</button>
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
      <form onSubmit={onSubmit}>
        <input name="text" placeholder="Add to every todo" required /> <button>Add here</button> as{' '}
        <img src={query.viewer.avatar({ size: 24 })} alt="" width={24} height={24} /> {query.viewer.name}
      </form>
    </section>
  );
}
