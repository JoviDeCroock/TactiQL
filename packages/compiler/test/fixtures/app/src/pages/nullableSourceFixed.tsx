import { startPages, startQuery, type User } from '../graphql';

// What TACTIQL1235 says to write: the feed starts in a component rendered once the source is there.
function Feed({ user }: { user: User }) {
  const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li>{edge.node.text}</li>)}</ul>;
}

export function MaybeViewer() {
  const viewer = startQuery().viewer;
  return <section>{viewer && <Feed user={viewer} />}</section>;
}
