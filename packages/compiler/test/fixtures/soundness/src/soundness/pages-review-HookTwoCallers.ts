import { startPages } from '../graphql';

export function HookTwoCallers() {
  const names = useTodos(1);
  const statuses = useTodos(2);
  return [names.pages[0]?.[0]?.text, statuses.pages[0]?.[1]?.done];
}

function useTodos(limit: number) {
  return startPages((query, offset = 0) => query.todos({ limit, offset }), () => undefined);
}
