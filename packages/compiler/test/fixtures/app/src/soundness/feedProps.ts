import { startMutation, startPages, startQuery, temporaryId, type Pages, type TodoConnection, type User } from '../graphql';

// A feed handed to a component as a prop (review F13): what the component reads of its pages
// is read from each page, and `insert: { into: feed }` there compiles as in the owner.

function useUserFeed(user: User) {
  return startPages(
    user,
    (user, after: string | null = null) => user.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
}
type Feed = ReturnType<typeof useUserFeed>;

function List({ feed }: { feed: Feed }) {
  return feed.pages.flatMap((page) => page.edges).map((edge) => `${edge.node.text} ${edge.node.done}`);
}

function Authors({ feed }: { feed: Pages<TodoConnection> }) {
  return feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.author?.name));
}

function Add({ feed }: { feed: Feed }) {
  const mutation = startMutation();
  return () => mutation.addTodo({ text: 'new' }, { insert: { into: feed, value: { id: temporaryId(), text: 'new', done: false, author: null }, at: 'end' } });
}

export function FeedAsProp() {
  const viewer = startQuery().viewer!;
  const feed = useUserFeed(viewer);
  return [List({ feed }), Authors({ feed }), typeof Add({ feed }), feed.hasMore];
}
