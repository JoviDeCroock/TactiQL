import { startPages } from '../graphql';

export function At() {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 2, offset }), () => undefined);
  return feed.pages.at(0)?.at(0)?.text;
}
