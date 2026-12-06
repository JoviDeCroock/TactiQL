import { startPages } from '../graphql';

export function LocallyBoundGuard(show: boolean) {
  const feed = startPages(
    (query, offset = 0) => ({
      items: query.todos({ limit: 2, offset }),
      viewer: show && offset === 0 ? query.viewer : null,
    }),
    (page, offset) => (page.items.length === 2 ? offset + 2 : undefined),
  );
  return feed.pages.flatMap((page) => page.items.map((todo) => page.viewer ? todo.author?.name : todo.text));
}
