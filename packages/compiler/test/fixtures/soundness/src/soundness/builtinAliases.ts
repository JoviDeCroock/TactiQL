import { startQuery } from '../graphql';

// What a built-in hands out is the argument's only where it holds the argument's
// objects: the new list's own slots and a pair's own elements are not the argument's.

type Box = { n: number };

export function OwnSlot(p: { items: Box[] }) {
  const q = startQuery();
  const copy = p.items.filter(Boolean);
  copy[0] = { n: 5 };
  return [q.todos({ limit: p.items[0]!.n }).length, copy[0]!.n];
}

export function OwnPair(p: Record<string, Box>) {
  const q = startQuery();
  const pairs = Object.entries(p);
  pairs[0]![1] = { n: 5 };
  return [q.todos({ limit: p.item!.n }).length, pairs[0]![1].n];
}

export function ReadOnly(p: Record<string, Box>) {
  const q = startQuery();
  let total = 0;
  for (const [key, box] of Object.entries(p)) total += key.length + box.n;
  return [q.todos({ limit: p.item!.n }).length, total];
}
