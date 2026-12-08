import { startMutation, startPages, type User } from '../graphql';

// remove: { from: feed, value } of a list whose first page comes with its parent, and of a root feed.
export function UserTodosRemove({ user }: { user: User }) {
  const feed = startPages(
    user,
    (user, after: string | null = null) => user.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  const mutation = startMutation();
  const todos = feed.pages.flatMap((page) => page.edges).map((edge) => edge.node);
  const drop = (index: number) => mutation.deleteTodo({ id: todos[index]!.id }, { remove: { from: feed, value: todos[index]! } });
  return [todos.map((todo) => todo.text), drop];
}

export function RootTodosRemove() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  const mutation = startMutation();
  const todos = feed.pages.flatMap((page) => page.edges).map((edge) => edge.node);
  const drop = (a: number, b: number) => mutation.deleteTodo({ id: todos[a]!.id }, { remove: { from: feed, value: [todos[a]!, todos[b]!] } });
  return [todos.map((todo) => todo.text), drop];
}
