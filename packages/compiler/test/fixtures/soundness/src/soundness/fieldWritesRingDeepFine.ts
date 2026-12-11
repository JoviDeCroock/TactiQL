import { startQuery } from '../graphql';

// Rings that hand a deeper object each round and write nothing a read reaches (fieldWritesRingDeep.ts): the value
// sent is the one read.

type Box = { n: number; child: Box; other: Box };

// Reads only.
function readA(box: Box, depth: number): number {
  return box.n + (depth > 0 ? readB(box.child, depth - 1) : 0);
}
function readB(box: Box, depth: number): number {
  return readA(box, depth);
}

export function ReadsOnly(p: Box) {
  const q = startQuery();
  const total = readB(p, 1);
  return [total, q.todos({ limit: p.child.n }).length];
}

// Writes under `other` only, however deep: not `p.child`.
function sideA(box: Box, depth: number): void {
  box.other.n += 1;
  if (depth > 0) sideB(box.other, depth - 1);
}
function sideB(box: Box, depth: number): void {
  sideA(box, depth);
}

export function OtherSide(p: Box) {
  const q = startQuery();
  sideB(p, 0);
  return q.todos({ limit: p.child.n }).length;
}
