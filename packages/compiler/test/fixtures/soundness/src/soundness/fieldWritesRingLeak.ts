import { startQuery } from '../graphql';

// A ring of two (`head` -> `member` -> `head`) where `head` writes what it is given. In one summary (`both`), `head` is
// summarized first, and `member` while `head` was still in progress: what `member` writes through `head` was the
// assumption made for a function in progress, which the write rule does not count as a write.

type Box = { n: number };

function head(box: Box, depth: number): void {
  box.n += 1;
  if (depth > 0) member(box, depth - 1);
}
function member(box: Box, depth: number): void {
  head(box, depth);
}

function both(a: Box, b: Box) {
  head(a, 0);
  member(b, 1);
}

/** `b.n` is written by `member(b, 1)` through `head` before the query reads it. */
export function Both(a: Box, b: Box) {
  const q = startQuery();
  both(a, b);
  return q.todos({ limit: b.n }).length;
}

/** The same call without `head` summarized first in the same summary. */
export function Direct(b: Box) {
  const q = startQuery();
  member(b, 1);
  return q.todos({ limit: b.n }).length;
}
