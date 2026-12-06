import { startQuery } from '../graphql';

// A guard any write between the start of the query and the read may change is widened:
// the field is fetched whatever the guard was when the query started, so it is there
// whatever it is at the read. (A guard is never rejected.)

export function GuardAfterLength(items: number[]) {
  const q = startQuery();
  items.length = 1;
  return items[1] == null ? q.todos({ limit: 1 }).length : 0;
}

export function GuardAfterExtend(items: number[]) {
  const q = startQuery();
  items[2] = 9;
  return items.length > 2 ? q.todos({ limit: 1 }).length : 0;
}

export function GuardThroughOther(p: { show: boolean }, other: { show: boolean }) {
  const q = startQuery();
  other.show = true;
  return p.show ? q.todo({ id: '1' })!.text : null;
}
