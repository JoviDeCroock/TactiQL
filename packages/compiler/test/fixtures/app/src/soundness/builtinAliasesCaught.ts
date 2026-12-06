import { startQuery } from '../graphql';

// Compiles; the development check catches it. Built-ins that hand out an object's
// members or a list's elements (`Object.entries`, `Object.values`, `find`, `filter`,
// `slice`, `entries`, `toSorted`), and a `let` assigned one: which member a write
// through them lands on is not certain to the compiler, so it compiles, and the check
// throws at the read when it is the one read.

type Box = { n: number };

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
