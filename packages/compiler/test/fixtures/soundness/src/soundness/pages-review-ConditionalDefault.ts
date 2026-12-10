import { startPages } from '../graphql';

export function ConditionalDefault(size: number) {
  const feed = startPages(
    (query, { offset, limit = size } = { offset: 0 }) => query.todos({ limit, offset }),
    (page, { offset, limit }) => page.length === (limit ?? size) ? { offset: offset + (limit ?? size) } : undefined,
  );
  return feed.pages.flat().map((todo) => todo.text);
}
