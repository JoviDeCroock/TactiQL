import { startPages } from '../graphql';

export function CapturedFragmentArg(size: number) {
  const feed = startPages(
    (query, offset = 0) => query.todos({ limit: 2, offset }),
    (page, offset) => page.length === 2 ? offset + 2 : undefined,
  );
  return feed.pages.flat().map((todo) => Avatar({ user: todo.author!, size }));
}

function Avatar({ user, size }: { user: import('../graphql').User; size: number }) {
  return user.avatar({ size });
}
