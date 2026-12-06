import { startPages } from '../graphql';

// Reads through the pages of a feed are selected on every page; a guard on the page
// parameter decides per page.
export function CursorFeed(size: number, withViewer: boolean) {
  const feed = startPages(
    (query, after: string | null = null) => ({
      list: query.todoPages({ first: size, after }),
      viewer: withViewer && after === null ? query.viewer : null,
    }),
    (page) => (page.list.pageInfo.hasNextPage ? page.list.pageInfo.endCursor : undefined),
  );
  return {
    texts: feed.pages.flatMap((page) => page.list.edges.map((edge) => edge.node.text)),
    viewer: feed.pages[0]?.viewer?.name ?? null,
    authors: feed.pages.flatMap((page) => page.list.edges).map((edge) => edge.node.author?.name),
  };
}

// A guard where the pages are read is computed for every page.
export function OffsetFeed(showDone: boolean) {
  const feed = startPages(
    (query, offset = 0) => query.todos({ limit: 2, offset }),
    (page, offset) => (page.length === 2 ? offset + 2 : undefined),
  );
  return feed.pages.flat().map((todo) => (showDone ? todo.done : todo.text));
}
