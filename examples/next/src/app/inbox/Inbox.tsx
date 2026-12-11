'use client';
import { startPages } from '../../graphql';
import { inbox } from '../../queries';

/** The inbox the page fetched: page one came with the page, "Load more" asks for the next from the browser. */
export function Inbox() {
  const feed = startPages(inbox);
  return (
    <section>
      <ol id="inbox">{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}</ol>
      {feed.error && <p role="alert">Could not load more: {feed.error.message}</p>}
      {(feed.hasMore || feed.error) && (
        <button id="inbox-more" disabled={feed.loading} onClick={() => (feed.error ? feed.retry() : feed.loadMore())}>
          {feed.error ? 'Retry' : feed.loading ? 'Loading…' : 'Load more'}
        </button>
      )}
    </section>
  );
}
