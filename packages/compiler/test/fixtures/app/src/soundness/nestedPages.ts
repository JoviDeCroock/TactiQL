import { startPages, startQuery, type User } from '../graphql';

// A list that belongs to each author: page one comes with the parent's query, later pages
// read the author again through node(id:). `first` and `done` are what a fragment argument is.
function authorTodos(user: User, first: number, done: boolean) {
  const feed = startPages(
    user,
    (user, after: string | null = null) => user.todoPages({ first, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return feed.pages.flatMap((page) => page.edges.map((edge) => (done ? edge.node.done : edge.node.text)));
}

// The parent renders the feed for two entities, the authors of todo 1 and todo 2.
export function Authors(first: number, done: boolean) {
  const todos = startQuery().todos({ limit: 2 });
  return todos.map((todo) => (todo.author ? [todo.author.name, authorTodos(todo.author, first, done)] : null));
}

// The query root as the source: page one is part of this query.
export function RootFeed(size: number) {
  const query = startQuery();
  const feed = startPages(
    query,
    (query, after: string | null = null) => query.todoPages({ first: size, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
  );
  return [query.viewer?.name, feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.text))];
}
