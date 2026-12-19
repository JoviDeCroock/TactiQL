import type { FormEvent } from 'react';
import { allTodos } from './feeds';
import { isRefreshing, refetch, startMutation, startPages, temporaryId } from './graphql';
import { TodoItem } from './TodoItem';
import { useViewer } from './useViewer';

/**
 * Every todo, two at a time (the definition in feeds.ts): each page is one request, and all
 * of them stay current. It polls: every 30 seconds each loaded page is asked for again
 * (another tab's edits show), and "Refresh all" asks now (`refetch(feed)`). While "Refresh all"
 * or a mutation asks the pages again the button says so (`isRefreshing(feed)`); a poll does not.
 * Whatever failed, a page "Load more" asked for or a poll, `feed.error.during` says which and
 * "Retry" (`feed.retry()`) does it again; the poll goes on at its pace meanwhile.
 * A todo added here shows at the start of this feed at once (`insert: { into: feed }`), and
 * one deleted here leaves it at once (`remove: { from: feed }`); other lists wait for the server.
 * `stableUnder`: a todo's status does not move it in or out of the feed (it is every todo,
 * oldest first), so a toggle patches the pages in place instead of asking each one again.
 */
export function AllTodos() {
  // The viewer from the hook Header uses: its query is in by the time this list shows.
  const viewer = useViewer();
  const mutation = startMutation();
  const feed = startPages(allTodos, { pollInterval: 30_000, stableUnder: ['status'] });

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const text = String(new FormData(form).get('text')).trim();
    form.reset();
    // Every field the feed's rows read: the viewer is the author of what they add.
    void mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text, status: 'OPEN', author: viewer } } });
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
      )}{' '}
      <button disabled={isRefreshing(feed)} onClick={() => void refetch(feed).catch(() => {})}>
        {isRefreshing(feed) ? 'Refreshing…' : 'Refresh all'}
      </button>
      <form onSubmit={onSubmit}>
        <input name="text" placeholder="Add to every todo" required /> <button>Add here</button> as{' '}
        <img src={viewer.avatar({ size: 24 })} alt="" width={24} height={24} /> {viewer.name}
      </form>
    </section>
  );
}
