import { startPages } from '../graphql';

export function ComputedReturn() {
  const feed = startPages(
    (query, offset = 0) => ({ items: query.todos({ limit: 2, offset }), offset }),
    (page) => page.items.length === 2 ? page.offset + 2 : undefined,
  );
  return feed.pages.flatMap((page) => page.items.map((todo) => (page.offset === 0 ? todo.text : todo.author!.name)));
}
