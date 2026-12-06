import { startQuery } from './graphql';
import { Row as RowA } from './a/Row';
import { Row as RowB } from './b/Row';

export function BothRows() {
  const q = startQuery();
  const todo = q.todo({ id: '4' })!;
  return [RowA(todo), RowB(todo)];
}

export function Collide() {
  const q = startQuery();
  return [q.todos({ limit: 48275 }).length, q.todos({ limit: 67493 }).length];
}

export function AnyKey(props: { key: string }) {
  const q = startQuery();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return q.viewer?.[props.key as any];
}

export function LateGuard(p: { opts?: { limit: number } }) {
  const q = startQuery();
  const ready = Math.random() > 0.5;
  return ready && p.opts ? q.todos({ limit: p.opts.limit }).length : 0;
}
