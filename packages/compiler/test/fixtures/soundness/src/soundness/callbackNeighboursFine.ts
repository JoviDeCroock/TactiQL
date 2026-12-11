import { startQuery } from '../graphql';

// Not writes of what is read (callbackNeighbours.ts has those): bound to another object,
// a callback that writes what it makes, a method's callback that writes another list.

type Box = { n: number; items: Box[] };

function bump(box: Box) {
  box.n += 1;
}
function runIt(done: () => void) {
  done();
}
function apply(box: Box, done: (box: Box) => void) {
  done(box);
}

export function BoundToOther(p: Box, other: Box) {
  const q = startQuery();
  runIt(bump.bind(null, other));
  const bound = bump.bind(null, other);
  bound();
  return q.todos({ limit: p.n }).length;
}

export function WritesItsOwn(p: Box) {
  const q = startQuery();
  apply(p, (inner) => {
    const copy = { ...inner };
    copy.n += 1;
  });
  return q.todos({ limit: p.n }).length;
}

export function OtherList(p: Box, other: Box) {
  const q = startQuery();
  apply(p, () => other.items.forEach((item) => void (item.n += 1)));
  return q.todos({ limit: p.items[0]!.n }).length;
}
