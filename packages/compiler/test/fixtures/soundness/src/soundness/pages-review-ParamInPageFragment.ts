import { startPages } from '../graphql';

export function ParamInPageFragment() {
  const feed = startPages(
    (query, offset = 0) => ({
      items: query.todos({ limit: 2, offset }),
      avatar: Avatar({ user: query.viewer!, size: offset + 5 }),
    }),
    (page, offset) => page.items.length === 2 ? offset + 2 : undefined,
  );
  return feed.pages.map((page) => page.avatar);
}

function Avatar({ user, size }: { user: import('../graphql').User; size: number }) {
  return user.avatar({ size });
}
