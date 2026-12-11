import { startQuery } from '../graphql';

// Not errors (callbackParamWrites.ts has those): the callback writes what the helper did
// not get from the caller, or the object is another than the one read.

type Box = { n: number; child: Box; items: Box[] };

function apply(box: Box, done: (box: Box) => void) {
  done(box);
}
function applyLocal(_box: Box, done: (box: Box) => void) {
  done({ n: 0 } as Box);
}

export function LocalObject(p: Box) {
  const q = startQuery();
  applyLocal(p, (inner) => void (inner.n += 1));
  return q.todos({ limit: p.n }).length;
}

export function OtherObject(p: Box, other: Box) {
  const q = startQuery();
  apply(other, (inner) => void (inner.n += 1));
  return q.todos({ limit: p.n }).length;
}

export function OtherName(p: Box) {
  const q = startQuery();
  apply(p, (inner) => void (inner.child = inner));
  return q.todos({ limit: p.n }).length;
}
