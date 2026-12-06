import { startPages } from '../graphql';

export function Loop() {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 2, offset }), () => undefined);
  const names: string[] = [];
  for (const [first] of feed.pages) names.push(first!.author!.name);
  return names;
}
