import { startPages } from '../graphql';

export function Reduce() {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 2, offset }), () => undefined);
  return feed.pages.reduce((sum, [first]) => sum + first!.text.length, 0);
}
