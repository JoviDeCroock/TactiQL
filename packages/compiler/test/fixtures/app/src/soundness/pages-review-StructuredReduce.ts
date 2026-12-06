import { startPages } from '../graphql';

export function StructuredReduce() {
  const feed = startPages(
    (query, offset = 0) => ({ items: query.todos({ limit: 2, offset }) }),
    (page, offset) => page.items.length === 2 ? offset + 2 : undefined,
  );
  return feed.pages.reduce((result, page) => result.concat(page.items.map((todo) => todo.text)), [] as string[]);
}
