import { startPages } from '../graphql';

export function DestructuredShadowedGuard(offset: number) {
  const feed = startPages(
    (query, { offset } = { offset: 0 }) => query.todos({ limit: 2, offset }),
    (page, { offset }) => page.length === 2 ? { offset: offset + 2 } : undefined,
  );
  return feed.pages.flat().map((todo) => offset > 0 ? todo.text : todo.done);
}
