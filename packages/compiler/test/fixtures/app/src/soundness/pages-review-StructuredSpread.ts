import { startPages } from '../graphql';

export function StructuredSpread() {
  const feed = startPages(
    (query, offset = 0) => ({ items: query.todos({ limit: 2, offset }) }),
    (page, offset) => page.items.length === 2 ? offset + 2 : undefined,
  );
  const copied = [...feed.pages];
  return copied.flatMap((page) => page.items.map((todo) => todo.text));
}
