import { startPages } from '../graphql';

export function CapturedGuard(defaultSize: number, withViewer: boolean) {
  const feed = startPages(
    (query, { offset, size } = { offset: 0, size: defaultSize }) => ({
      items: query.todos({ limit: size, offset }),
      viewer: withViewer && offset === 0 ? query.viewer : null,
    }),
    (page, param) => page.items.length === param.size ? { ...param, offset: param.offset + param.size } : undefined,
  );
  return [feed.pages.flatMap(({ items }) => items.map((todo) => todo.text)), feed.pages[0]?.viewer?.name];
}
