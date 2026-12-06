import { startQuery } from '../graphql';

export function TodoTitle({ id }: { id: string }) {
  const query = startQuery();
  const todo = query.todo({ id: String(Number(id)) });
  return todo?.text;
}
