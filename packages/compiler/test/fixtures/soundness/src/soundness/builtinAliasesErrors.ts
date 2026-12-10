import { startQuery } from '../graphql';

// Built-ins that return what they were given: the value of `Object.assign` and
// `Object.seal` is their target, `list.at(0)` is `list[0]`. A write through them after
// the query starts changes the argument: every read is an error. (Built-ins that hand
// out some member or element compile, and the check catches them: builtinAliasesCaught.ts.)

type Box = { n: number };

export function AssignReturned(p: Box) {
  const q = startQuery();
  Object.assign(p, { other: true }).n = 2;
  return q.todos({ limit: p.n }).length;
}

export function AssignAlias(p: Box) {
  const q = startQuery();
  const a = Object.assign(p, {});
  a.n++;
  return q.todos({ limit: p.n }).length;
}

export function SealReturned(p: Box) {
  const q = startQuery();
  Object.seal(p).n = 2;
  return q.todos({ limit: p.n }).length;
}

export function AtAlias(p: { items: Box[] }) {
  const q = startQuery();
  const first = p.items.at(0)!;
  first.n = 2;
  return q.todos({ limit: p.items[0]!.n }).length;
}
