import { startQuery } from '../graphql';

// Writes after the query starts that cannot change what it read: a property the read
// does not depend on, a new object's own property (a copy, a literal, a let assigned a
// new object first). Each sends the value the source reads.
type P = { o: { n: number }; n: number; other?: boolean };

function setN(x: { n: number }) {
  x.n = 2;
}

export function AssignOther(p: P) {
  const q = startQuery();
  Object.assign(p, { other: true });
  return q.todos({ limit: p.n }).length;
}

export function ReflectOther(p: P) {
  const q = startQuery();
  Reflect.set(p, 'other', true);
  return q.todos({ limit: p.n }).length;
}

export function DefineOther(p: P) {
  const q = startQuery();
  Object.defineProperty(p, 'other', { value: true });
  return q.todos({ limit: p.n }).length;
}

export function CopyOwn(p: P) {
  const copy = { ...p };
  const q = startQuery();
  copy.n = 3;
  return q.todos({ limit: p.n }).length;
}

export function CopyAssigned(p: P) {
  const copy = { ...p };
  const q = startQuery();
  Object.assign(copy, { n: 3 });
  return q.todos({ limit: p.n }).length;
}

export function CopyPassed(p: P) {
  const q = startQuery();
  setN({ ...p });
  return q.todos({ limit: p.n }).length;
}

export function RestOwn(p: P) {
  const { ...rest } = p;
  const q = startQuery();
  rest.o = { n: 3 };
  return q.todos({ limit: p.o.n }).length;
}

export function WrapperOwn(p: P) {
  const w = { o: p.o };
  const q = startQuery();
  w.o = { n: 3 };
  return q.todos({ limit: p.o.n }).length;
}

export function ArrayCopyPushed(list: { n: number }[]) {
  const copy = [...list];
  const q = startQuery();
  copy.push({ n: 3 });
  return q.todos({ limit: list.length }).length;
}

export function Reassigned(p: P) {
  let alias = p;
  const q = startQuery();
  alias = { n: 0, o: { n: 0 } };
  alias.n = 3;
  alias.o.n = 3;
  return q.todos({ limit: p.n + p.o.n }).length;
}

export function ReassignedInBlock(p: P, flag: boolean) {
  let alias = p;
  const q = startQuery();
  if (flag) {
    alias = { n: 0, o: { n: 0 } };
    alias.n = 3;
  }
  return q.todos({ limit: p.n }).length;
}

export function ReassignedInLoop(p: P) {
  let alias = p;
  const q = startQuery();
  for (let i = 0; i < 2; i++) {
    alias = { n: i, o: { n: i } };
    alias.n = 3;
  }
  return q.todos({ limit: p.n }).length;
}
