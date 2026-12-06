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

function bump(o: { n: number }) {
  o.n++;
}

// Changed by a call before the query starts: the value sent is the one read.
export function CalledBefore(p: { n: number }) {
  bump(p);
  const q = startQuery();
  return q.todos({ limit: p.n }).length;
}

// A call that changes another object.
export function OtherArgument(p: { n: number }, r: { n: number }) {
  const q = startQuery();
  bump(r);
  return q.todos({ limit: p.n }).length;
}

// Changed through a destructured binding before the query starts.
export function DestructuredBefore(p: { o: { n: number } }) {
  const { o } = p;
  o.n++;
  const q = startQuery();
  return q.todos({ limit: p.o.n }).length;
}

// Another binding of the same name, in an inner block, is another object.
export function Shadowed(p: { n: number }) {
  const q = startQuery();
  {
    const p = { n: 1 };
    p.n++;
  }
  return q.todos({ limit: p.n }).length;
}
