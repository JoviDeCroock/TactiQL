import { startQuery, type Todo } from './graphql';

declare const other: { inner: { todo: Todo } };

export function Unfollowed() {
  const q = startQuery();
  let todo = q.todo({ id: '1' });
  ({ inner: { todo } } = other);
  return todo?.text;
}

let pageSize = 10;
export function grow() {
  pageSize += 10;
}

export function Changing(props: { limit: number }) {
  let limit = props.limit;
  const q = startQuery();
  if (limit > 10) limit = 10;
  return [q.todos({ limit }).length, q.todos({ limit: pageSize }).length];
}
