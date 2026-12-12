'use client';
import { startPages } from '../graphql';
import { inbox } from '../queries';

/**
 * A feed, page by page, in a client component: page one is what the page preloaded on the
 * server (sent by <Hydrate>), the next ones load in the browser.
 */
export function Feed() {
  const feed = startPages(inbox);
  return (
    <section>
      <ol id="feed">{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.cursor}>{edge.node.text}</li>)}</ol>
      {/* What failed: the pages stay, the error says what it was (feed.error.during), and retry() does it again. */}
      {feed.error && <p role="alert">{feed.error.during === 'page' ? 'Could not load more' : 'Could not refresh'}: {feed.error.message}</p>}
      {(feed.hasMore || feed.error) && <button id="more" disabled={feed.loading} onClick={() => (feed.error ? feed.retry() : feed.loadMore())}>{feed.error ? 'Retry' : 'More'}</button>}
    </section>
  );
}
