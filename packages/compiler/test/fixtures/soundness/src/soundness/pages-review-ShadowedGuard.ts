import { startPages } from '../graphql';

export function ShadowedGuard(offset: number) {
  const feed = startPages(
    (query, offset = 0) => query.todos({ limit: 2, offset }),
    (page, offset) => page.length === 2 ? offset + 2 : undefined,
  );
  return feed.pages.flat().map((todo) => offset > 0 ? todo.text : todo.done);
}
