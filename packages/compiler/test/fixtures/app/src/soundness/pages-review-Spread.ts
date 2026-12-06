import { startPages } from '../graphql';

export function Spread() {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 2, offset }), () => undefined);
  const { pages: [first] } = feed;
  return [...first!].slice(0, 1).map(({ text }) => text);
}
