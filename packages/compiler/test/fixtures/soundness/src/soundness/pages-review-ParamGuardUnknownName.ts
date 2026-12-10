import { startPages } from '../graphql';

export function ParamGuardUnknownName(size: number) {
  const feed = startPages(
    (query, offset = 0) => query.todos({ limit: size, offset }),
    (page, start) => (start === 0 ? page[0]?.author?.name : page[0]?.text) && start < 2 ? start + size : undefined,
  );
  return feed.pages.flat().map((todo) => todo.id);
}
