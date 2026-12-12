import { startQuery } from '../graphql';

// Rings that hand a deeper object each round (`walkB(p)` -> `walkA(box)` -> `walkB(box.child)`): what a ring's
// function writes is found in rounds, its recursive calls writing what the round before found, until a round finds
// no more; four steps below a parameter it writes anything (a ring may go deeper than any read). Each read is
// TACTIQL1004. Was: what the ring writes one step down was the assumption made for a function in progress, which the
// write rule does not count, and `$n` was hoisted (the head's summary named one step more, the next was missed).
// Not a write of what is read: fieldWritesRingDeepFine.ts.

type Box = { n: number; child: Box; other: Box };

function walkA(box: Box, depth: number): void {
  box.n += 1;
  if (depth > 0) walkB(box.child, depth - 1);
}
function walkB(box: Box, depth: number): void {
  walkA(box, depth);
}

// Entered at a member: `walkB` is summarized first.
export function WriteMember(p: Box) {
  const q = startQuery();
  walkB(p, 2);
  return q.todos({ limit: p.child.n }).length;
}
// Entered at the head, two rounds down.
export function WriteHead(p: Box) {
  const q = startQuery();
  walkA(p, 2);
  return q.todos({ limit: p.child.child.n }).length;
}
// Below the depth a summary names: anything there.
export function WriteDeep(p: Box) {
  const q = startQuery();
  walkB(p, 9);
  return q.todos({ limit: p.child.child.child.child.child.child.n }).length;
}

// A callback the ring runs with a deeper object each round.
function runA(box: Box, depth: number, done: (box: Box) => void): void {
  done(box);
  if (depth > 0) runB(box.child, depth - 1, done);
}
function runB(box: Box, depth: number, done: (box: Box) => void): void {
  runA(box, depth, done);
}

export function RunMember(p: Box) {
  const q = startQuery();
  runB(p, 2, (inner) => void (inner.n += 1));
  return q.todos({ limit: p.child.n }).length;
}
export function RunHead(p: Box) {
  const q = startQuery();
  runA(p, 2, (inner) => void (inner.n += 1));
  return q.todos({ limit: p.child.child.n }).length;
}
export function RunDeep(p: Box) {
  const q = startQuery();
  runB(p, 9, (inner) => void (inner.n += 1));
  return q.todos({ limit: p.child.child.child.child.child.child.n }).length;
}

// Two ways down each round (`child`, `other`), as a tree walk.
function treeA(box: Box, depth: number): void {
  box.n += 1;
  if (depth > 0) {
    treeB(box.child, depth - 1);
    treeB(box.other, depth - 1);
  }
}
function treeB(box: Box, depth: number): void {
  treeA(box.other, depth);
}

export function Tree(p: Box) {
  const q = startQuery();
  treeB(p, 3);
  return q.todos({ limit: p.other.child.other.n }).length;
}

// A callback found deeper each round (`options.next.done`): past four steps, a function the compiler does not follow,
// which may write what it is handed.
type Options = { done: (box: Box) => void; next: Options };
function handA(box: Box, options: Options, depth: number): void {
  if (depth > 0) handB(box, options.next, depth - 1);
  else options.done(box);
}
function handB(box: Box, options: Options, depth: number): void {
  handA(box, options, depth);
}

export function HandDeep(p: Box, options: Options) {
  const q = startQuery();
  handB(p, options, 6);
  return q.todos({ limit: p.n }).length;
}
