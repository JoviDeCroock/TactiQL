import { startPages, startQuery, type User } from '../graphql';

// A nested feed's source that may be missing (review F18): TACTIQL1235 names it and its type.
export function MaybeViewer() {
  const viewer = startQuery().viewer;
  const feed = startPages(
    viewer,
    (viewer, after: string | null = null) => viewer.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li>{edge.node.text}</li>)}</ul>;
}

export function MaybeAuthor({ author }: { author: User | null }) {
  const feed = startPages(
    author,
    (author, after: string | null = null) => author.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li>{edge.node.text}</li>)}</ul>;
}
