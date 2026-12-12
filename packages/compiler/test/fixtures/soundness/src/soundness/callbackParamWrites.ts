import { startQuery } from '../graphql';

// A callback that writes its own parameter, run by a project function with an object the
// caller passed it: the write lands on that object. Each is TACTIQL1004 at the read.

type Box = { n: number; child: Box; items: Box[] };

function apply(box: Box, done: (box: Box) => void) {
  done(box);
}
function applyChild(box: Box, done: (box: Box) => void) {
  done(box.child);
}
function applyHeld(box: Box, options: { done: (box: Box) => void }) {
  options.done(box);
}
function applyCalled(box: Box, done: (this: unknown, box: Box) => void) {
  done.call(undefined, box);
}
function applyOn(box: Box, done: (box: Box) => void) {
  apply(box, done);
}
function applyEach(boxes: Box[], done: (box: Box) => void) {
  boxes.forEach(done);
}
function applyLoop(boxes: Box[], done: (box: Box) => void) {
  for (const box of boxes) done(box);
}
function applySecond(_first: Box, box: Box, done: (other: Box, box: Box) => void) {
  done(_first, box);
}
function bump(box: Box) {
  box.n += 1;
}

export function Inline(p: Box) {
  const q = startQuery();
  apply(p, (inner) => {
    inner.n += 1;
  });
  return q.todos({ limit: p.n }).length;
}

export function Named(p: Box) {
  const q = startQuery();
  apply(p, bump);
  return q.todos({ limit: p.n }).length;
}

export function Child(p: Box) {
  const q = startQuery();
  applyChild(p, (inner) => {
    inner.n += 1;
  });
  return q.todos({ limit: p.child.n }).length;
}

export function Held(p: Box) {
  const q = startQuery();
  applyHeld(p, { done: (inner) => void (inner.n += 1) });
  return q.todos({ limit: p.n }).length;
}

export function Called(p: Box) {
  const q = startQuery();
  applyCalled(p, (inner) => void (inner.n += 1));
  return q.todos({ limit: p.n }).length;
}

export function HandedOn(p: Box) {
  const q = startQuery();
  applyOn(p, (inner) => void (inner.n += 1));
  return q.todos({ limit: p.n }).length;
}

export function Each(p: Box) {
  const q = startQuery();
  applyEach(p.items, (inner) => void (inner.n += 1));
  return q.todos({ limit: p.items[0]!.n }).length;
}

export function Loop(p: Box) {
  const q = startQuery();
  applyLoop(p.items, (inner) => void (inner.n += 1));
  return q.todos({ limit: p.items[0]!.n }).length;
}

export function Second(p: Box, other: Box) {
  const q = startQuery();
  applySecond(other, p, (_o, inner) => void (inner.n += 1));
  return q.todos({ limit: p.n }).length;
}

// Handed around a ring of helpers before it runs: entered at the head, and at a member.
function ringHead(box: Box, depth: number, done: (box: Box) => void) {
  if (depth > 0) ringMember(box, depth - 1, done);
  else done(box);
}
function ringMember(box: Box, depth: number, done: (box: Box) => void) {
  ringHead(box, depth, done);
}
export function RingHead(p: Box) {
  const q = startQuery();
  ringHead(p, 2, (inner) => void (inner.n += 1));
  return q.todos({ limit: p.n }).length;
}
export function RingMember(p: Box) {
  const q = startQuery();
  ringMember(p, 2, (inner) => void (inner.n += 1));
  return q.todos({ limit: p.n }).length;
}
