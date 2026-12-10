import { startQuery } from '../graphql';

// A ring of functions that call each other and hand on a callback they may run before they
// return (a page's request, its answer, a retry of it): each calls two others. The compiler
// summarizes what each writes and which parameters it calls once per function, not once per
// path through the ring (2^16 of them).

type Box = { n: number };

function step0(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step1(box, depth - 1, done);
    step2(box, depth - 1, done);
  } else done(box);
}
function step1(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step2(box, depth - 1, done);
    step3(box, depth - 1, done);
  } else done(box);
}
function step2(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step3(box, depth - 1, done);
    step4(box, depth - 1, done);
  } else done(box);
}
function step3(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step4(box, depth - 1, done);
    step5(box, depth - 1, done);
  } else done(box);
}
function step4(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step5(box, depth - 1, done);
    step6(box, depth - 1, done);
  } else done(box);
}
function step5(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step6(box, depth - 1, done);
    step7(box, depth - 1, done);
  } else done(box);
}
function step6(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step7(box, depth - 1, done);
    step8(box, depth - 1, done);
  } else done(box);
}
function step7(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step8(box, depth - 1, done);
    step9(box, depth - 1, done);
  } else done(box);
}
function step8(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step9(box, depth - 1, done);
    step10(box, depth - 1, done);
  } else done(box);
}
function step9(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step10(box, depth - 1, done);
    step11(box, depth - 1, done);
  } else done(box);
}
function step10(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step11(box, depth - 1, done);
    step12(box, depth - 1, done);
  } else done(box);
}
function step11(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step12(box, depth - 1, done);
    step13(box, depth - 1, done);
  } else done(box);
}
function step12(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step13(box, depth - 1, done);
    step14(box, depth - 1, done);
  } else done(box);
}
function step13(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step14(box, depth - 1, done);
    step15(box, depth - 1, done);
  } else done(box);
}
function step14(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step15(box, depth - 1, done);
    step0(box, depth - 1, done);
  } else done(box);
}
function step15(box: Box, depth: number, done: (box: Box) => void): void {
  if (depth > 0) {
    step0(box, depth - 1, done);
    step1(box, depth - 1, done);
  } else done(box);
}

/** Reads `p.n` for the query, then walks the ring, which only reads it: the value sent is the one read. */
export function Ringed(p: Box) {
  const q = startQuery();
  let seen = 0;
  const count = q.todos({ limit: p.n }).length;
  step0(p, 3, (box) => {
    seen += box.n;
  });
  return [count, seen];
}
