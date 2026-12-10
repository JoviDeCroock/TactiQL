import { startPages } from '../graphql';

export function NextGuardOutside(chooseAuthor: boolean) {
  const feed = startPages(
    (query, offset = 0) => query.todos({ limit: 2, offset }),
    (page, offset) => (page.length && (chooseAuthor ? page[0]!.author?.name : page[0]!.text) && offset < 2)
      ? offset + 2
      : undefined,
  );
  return feed.pages.flatMap((page) => page.map((todo) => todo.id));
}
