// One feed loaded page by page.
import { createRoot } from 'react-dom/client';
import { Provider } from '@tactiql/runtime/react';
import { client } from './client';
import { startPages } from './graphql';

function Todos() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return (
    <ul>
      {feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.cursor}>{edge.node.text}</li>)}
      {feed.hasMore && <button onClick={() => feed.loadMore()}>More</button>}
    </ul>
  );
}

createRoot(document.body).render(<Provider value={client}><Todos /></Provider>);
