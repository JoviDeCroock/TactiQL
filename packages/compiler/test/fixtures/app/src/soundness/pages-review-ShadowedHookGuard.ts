import { startPages } from '../graphql';

export function ShadowedHookGuard(limit: number) {
  const feed = useTodos(2);
  return feed.pages.flat().map((todo) => limit > 0 ? todo.text : todo.done);
}

function useTodos(limit: number) {
  return startPages((query, offset = 0) => query.todos({ limit, offset }), () => undefined);
}
