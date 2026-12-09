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

// Writes through `this`, callbacks, outer bindings and rest parameters, all before the
// query starts: done by then, so the value sent is the one read.
class Flag {
  on = false;
  n = 1;
  toggle() {
    this.on = !this.on;
  }
  bump() {
    this.n++;
  }
}

export function MethodBefore() {
  const p = new Flag();
  p.bump();
  const q = startQuery();
  return q.todos({ limit: p.n }).length;
}

export function ForEachBefore(items: { n: number }[]) {
  items.forEach((item) => item.n++);
  const q = startQuery();
  return q.todos({ limit: items[0]!.n }).length;
}

function bumpRest(...xs: { n: number }[]) {
  for (const x of xs) x.n++;
}

export function RestBefore(p: { n: number }) {
  bumpRest(p);
  const q = startQuery();
  return q.todos({ limit: p.n }).length;
}

// A method that changes another property, and a callback that changes other objects.
export function OtherMember(p: { n: number }) {
  const flag = new Flag();
  const q = startQuery();
  flag.toggle();
  [1, 2].forEach((n) => flag.n + n);
  return q.todos({ limit: p.n }).length;
}

// A guard a method changes after the query starts: the field is fetched regardless.
export function GuardByMethod() {
  const flag = new Flag();
  const q = startQuery();
  flag.toggle();
  return flag.on && q.todo({ id: '1' })?.text;
}

// Handlers that change other objects are defined, but not called on the way to the read.
const settings = { n: 2 };
export function Handler(p: { n: number }) {
  const q = startQuery();
  const onClick = () => {
    settings.n++;
  };
  return [q.todos({ limit: p.n }).length, onClick, () => bumpRest(settings)];
}

// Another member of a local object made with a prop: the argument is not stale.
export function LocalOtherMember({ size }: { size: number }) {
  const filter = { limit: size, seen: 0 };
  const q = startQuery();
  filter.seen++;
  return q.todos({ limit: filter.limit }).length + filter.seen;
}
