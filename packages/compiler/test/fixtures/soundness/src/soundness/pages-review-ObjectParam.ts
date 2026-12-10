import { startPages } from '../graphql';

export function ObjectParam(size: number) {
  const feed = startPages(
    (query, { offset, size: limit } = { offset: 0, size }) => ({
      items: query.todos({ limit, offset }),
      viewer: offset === 0 ? query.viewer : null,
    }),
    ({ items }, { offset, size }) => items.length === size ? { offset: offset + size, size } : undefined,
  );
  return [feed.pages.map((page) => page.items.map((todo) => todo.text)), feed.pages[0]?.viewer?.name];
}
