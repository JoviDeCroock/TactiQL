import { Code, Guide } from '../reading';
import { base, metadata } from '../guides';

export function head() {
  return metadata('Pagination', 'Fetch another page of books while keeping the rows already on screen.');
}

export function Component() {
  return <Guide path="pagination" intro="Give a reading list a Load more button with startPages(). It keeps the pages together as the cache changes and leaves the current rows on screen if the next request fails.">
    <h2>Fetch ten books at a time</h2>
    <p>This version uses the <a href={base + 'mutations'}>reading list schema and BookRow</a>. The API accepts a limit and an offset. Request eleven books, display ten, and use the extra book to decide whether another page exists.</p>
    <Code file="src/ReadingList.tsx">{`import { startPages } from './graphql';
import { BookRow } from './BookRow';

export function ReadingList() {
  const feed = startPages(
    (query, offset = 0) => query.books({ limit: 11, offset }),
    (books, offset) => books.length > 10 ? offset + 10 : undefined,
  );
  return <>
    <ul>{feed.pages.flatMap(books => books.slice(0, 10))
      .map(book => <BookRow key={book.id} book={book} />)}</ul>
    {feed.error && <p role="alert">Could not load more books.</p>}
    {feed.hasMore && <button disabled={feed.loading} onClick={() => feed.loadMore()}>
      {feed.loading ? 'Loading…' : feed.error ? 'Retry' : 'Load more'}
    </button>}
  </>;
}`}</Code>
    <p>The first callback reads one page. The second returns the next offset, or <code>undefined</code> when the list is complete. A failed next page leaves earlier pages visible. Calling <code>loadMore()</code> again retries it.</p>
    <h2>Use a cursor instead</h2>
    <p>For a connection field, start with <code>after: string | null = null</code>. Read the connection with <code>{'{ first: 10, after }'}</code> and return <code>page.pageInfo.endCursor</code> when <code>hasNextPage</code> is true. Render the nodes from each page’s edges. When a filter captured by the page callback changes, the feed starts over.</p>
    <p>To refresh every loaded page together, call the generated <code>refetch(feed)</code>.</p>
  </Guide>;
}
