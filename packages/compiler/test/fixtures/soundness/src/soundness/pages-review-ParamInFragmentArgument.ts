import { startPages } from '../graphql';

export function ParamInFragmentArgument() {
  const feed = startPages(
    (query, offset = 0) => query.todos({ limit: 2, offset }),
    (page, start) => start === 0 && Avatar({ user: page[0]!.author!, size: start + 5 }) ? start + 2 : undefined,
  );
  return feed.pages.flat().map((todo) => todo.id);
}

function Avatar({ user, size }: { user: import('../graphql').User; size: number }) {
  return user.avatar({ size });
}
