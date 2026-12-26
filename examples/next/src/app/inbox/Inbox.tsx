'use client';
import { isRefreshing, startPages } from '../../graphql';
import { inbox } from '../../queries';

/**
 * The inbox the page fetched: page one came with the page, "Load more" asks for the next from the browser.
 * When Compose adds a todo the pages are asked again: "Updating…" shows until they are in
 * (`isRefreshing(feed)`, false in the server's HTML and while it hydrates).
 */
export function Inbox() {
  const feed = startPages(inbox);
  return (
    <section>
      <ol id="inbox">{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}</ol>
      {isRefreshing(feed) && <p id="inbox-refreshing">Updating…</p>}
      {feed.error && <p role="alert">{feed.error.during === 'page' ? 'Could not load more' : 'Could not update'}: {feed.error.message}</p>}
      {(feed.hasMore || feed.error) && (
        <button id="inbox-more" disabled={feed.loading} onClick={() => (feed.error ? feed.retry() : feed.loadMore())}>
          {feed.error ? 'Retry' : feed.loading ? 'Loading…' : 'Load more'}
        </button>
      )}
    </section>
  );
}
