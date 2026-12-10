import { startPages } from '../graphql';

export function ExtractedRest() {
  const feed = startPages(
    (query, [offset, limit] = [0, 2]) => query.todos({ limit, offset }),
    (page, [offset, limit]) => page.length === limit ? [offset + limit, limit] as [number, number] : undefined,
  );
  const { pages: [, ...rest] } = feed;
  return rest.flat().map((todo) => todo.text);
}
