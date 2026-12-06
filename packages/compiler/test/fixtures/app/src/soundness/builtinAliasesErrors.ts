import { startQuery } from '../graphql';

// Built-ins that return or yield what they were given: the value of `Object.assign` is
// its target, `Object.values` and `Object.entries` hand out the object's members, and
// list methods hand out the list or its elements. A write through any of them after
// the query starts changes the argument: every read is an error.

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

export function EntriesLoop(p: Record<string, Box>) {
  const q = startQuery();
  for (const [, box] of Object.entries(p)) box.n++;
  return q.todos({ limit: p.item!.n }).length;
}

export function EntriesIndexed(p: Record<string, Box>) {
  const q = startQuery();
  Object.entries(p)[0]![1].n = 2;
  return q.todos({ limit: p.item!.n }).length;
}

export function ValuesLoop(p: Record<string, Box>) {
  const q = startQuery();
  for (const box of Object.values(p)) box.n++;
  return q.todos({ limit: p.item!.n }).length;
}

export function ValuesIndexed(p: Record<string, Box>) {
  const q = startQuery();
  Object.values(p)[0]!.n = 2;
  return q.todos({ limit: p.item!.n }).length;
}

export function Find(p: { items: Box[] }) {
  const q = startQuery();
  p.items.find((item) => item.n > 0)!.n = 2;
  return q.todos({ limit: p.items[0]!.n }).length;
}

export function AtAlias(p: { items: Box[] }) {
  const q = startQuery();
  const first = p.items.at(0)!;
  first.n = 2;
  return q.todos({ limit: p.items[0]!.n }).length;
}

export function FilterIndexed(p: { items: Box[] }) {
  const q = startQuery();
  p.items.filter(Boolean)[0]!.n = 2;
  return q.todos({ limit: p.items[0]!.n }).length;
}

export function SliceLoop(p: { items: Box[] }) {
  const q = startQuery();
  for (const item of p.items.slice()) item.n++;
  return q.todos({ limit: p.items[0]!.n }).length;
}

export function ListEntriesLoop(p: { items: Box[] }) {
  const q = startQuery();
  for (const [, item] of p.items.entries()) item.n++;
  return q.todos({ limit: p.items[0]!.n }).length;
}

export function SortedChain(p: { items: Box[] }) {
  const q = startQuery();
  p.items.toSorted((a, b) => a.n - b.n).filter(Boolean)[0]!.n = 2;
  return q.todos({ limit: p.items[0]!.n }).length;
}

export function AssignedLater(p: { items: Box[] }) {
  let found: Box | undefined;
  found = p.items.find((item) => item.n > 0);
  const q = startQuery();
  if (found) found.n = 2;
  return q.todos({ limit: p.items[0]!.n }).length;
}
