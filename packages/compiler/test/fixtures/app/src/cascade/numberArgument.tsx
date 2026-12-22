import { startQuery } from '../graphql';

const idOfSlug = (slug: string) => slug.split('-')[0]!;

export function TodoTitle({ id }: { id: string }) {
  const query = startQuery();
  const todo = query.todo({ id: idOfSlug(id) });
  return todo?.text;
}
