import { startQuery } from '../graphql';

// Written before the query starts: the value sent is the one read.
export function WrittenBefore(p: { limit: number }) {
  p.limit++;
  const q = startQuery();
  return q.todos({ limit: p.limit }).length;
}

// A guard written after the query starts cannot decide the read: it is fetched regardless.
export function GuardWritten(p: { show: boolean }) {
  const q = startQuery();
  p.show = true;
  return p.show && q.todo({ id: '1' })?.text;
}

// Writes to other properties do not matter.
export function OtherProperty(p: { limit: number; seen: number }) {
  const q = startQuery();
  p.seen++;
  return q.todos({ limit: p.limit }).length;
}
