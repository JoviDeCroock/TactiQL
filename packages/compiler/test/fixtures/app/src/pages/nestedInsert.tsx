import { startMutation, startPages, temporaryId, type User } from '../graphql';

// insert: { into: feed } of a list whose first page comes with its parent.
export function UserTodosAdd({ user }: { user: User }) {
  const feed = startPages(
    user,
    (user, after: string | null = null) => user.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  const mutation = startMutation();
  const add = (text: string) => mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text, done: false } } });
  return [feed.pages.flatMap((page) => page.edges).map((edge) => edge.node.text), add];
}
