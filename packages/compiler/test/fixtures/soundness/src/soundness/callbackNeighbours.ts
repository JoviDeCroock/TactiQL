import { startQuery } from '../graphql';

// The neighbours of a callback a helper runs with the object (callbackParamWrites.ts):
// each writes `p` after the query starts, through a callback, and is TACTIQL1004 at the
// read. (By a library's helper, or one a parameter holds: the development check,
// callbackNeighboursCaught.ts. What is not a write of `p`: callbackNeighboursFine.ts.)

type Box = { n: number; items: Box[]; tags: string[] };

function apply(box: Box, done: (box: Box) => void) {
  done(box);
}
function bump(box: Box) {
  box.n += 1;
}

// Run in a loop of the caller.
export function InLoop(p: Box) {
  const q = startQuery();
  for (let round = 0; round < 2; round++) apply(p, (inner) => void (inner.n += 1));
  return q.todos({ limit: p.n }).length;
}

// The callback writes with a method: a built-in that changes its argument, a list's mutator, an array method's callback.
export function AssignInside(p: Box) {
  const q = startQuery();
  apply(p, (inner) => void Object.assign(inner, { n: 2 }));
  return q.todos({ limit: p.n }).length;
}
export function PushInside(p: Box) {
  const q = startQuery();
  apply(p, (inner) => void inner.tags.push('x'));
  return q.todos({ limit: p.tags.length }).length;
}
export function ForEachInside(p: Box) {
  const q = startQuery();
  apply(p, (inner) => inner.items.forEach((item) => void (item.n += 1)));
  return q.todos({ limit: p.items[0]!.n }).length;
}

// The helper is a method: of an object literal, of a class.
const tools = {
  apply(box: Box, done: (box: Box) => void) {
    done(box);
  },
};
class Runner {
  apply(box: Box, done: (box: Box) => void) {
    done(box);
  }
}
export function ObjectMethod(p: Box) {
  const q = startQuery();
  tools.apply(p, (inner) => void (inner.n += 1));
  return q.todos({ limit: p.n }).length;
}
export function ClassMethod(p: Box) {
  const runner = new Runner();
  const q = startQuery();
  runner.apply(p, (inner) => void (inner.n += 1));
  return q.todos({ limit: p.n }).length;
}

// Returned by the helper, and run by the caller.
function pass(done: (box: Box) => void) {
  return done;
}
export function ReturnedThenRun(p: Box) {
  const q = startQuery();
  const run = pass((inner) => void (inner.n += 1));
  run(p);
  return q.todos({ limit: p.n }).length;
}

// Bound: to the object, then run by the caller or by a helper.
function runIt(done: () => void) {
  done();
}
export function BoundThenRun(p: Box) {
  const q = startQuery();
  const bound = bump.bind(null, p);
  bound();
  return q.todos({ limit: p.n }).length;
}
export function BoundToHelper(p: Box) {
  const q = startQuery();
  runIt(bump.bind(null, p));
  return q.todos({ limit: p.n }).length;
}

// The callback hands its parameter on to a function that writes it.
export function HandsOn(p: Box) {
  const q = startQuery();
  apply(p, (inner) => bump(inner));
  return q.todos({ limit: p.n }).length;
}

// Async callbacks: the helper awaits it, or does not.
async function applyAsync(box: Box, done: (box: Box) => Promise<void>) {
  await done(box);
}
export async function AsyncAwaited(p: Box) {
  const q = startQuery();
  await applyAsync(p, async (inner) => {
    await Promise.resolve();
    inner.n += 1;
  });
  return q.todos({ limit: p.n }).length;
}
export async function AsyncNotAwaited(p: Box) {
  const q = startQuery();
  apply(p, async (inner) => {
    await Promise.resolve();
    inner.n += 1;
  });
  await Promise.resolve();
  await Promise.resolve();
  return q.todos({ limit: p.n }).length;
}

// A generator helper: the callback runs as it is iterated.
function* applyEach(box: Box, done: (box: Box) => void) {
  yield 1;
  done(box);
}
export function GeneratorHelper(p: Box) {
  const q = startQuery();
  for (const _ of applyEach(p, (inner) => void (inner.n += 1)));
  return q.todos({ limit: p.n }).length;
}

// Stored, and run later by another function of the project: it runs an element of a
// list, a function the compiler cannot follow, which may write what it is handed.
const handlers: ((box: Box) => void)[] = [];
function on(handler: (box: Box) => void) {
  handlers.push(handler);
}
function emit(box: Box) {
  for (const handler of handlers) handler(box);
}
export function StoredThenRun(p: Box) {
  on((inner) => void (inner.n += 1));
  const q = startQuery();
  emit(p);
  return q.todos({ limit: p.n }).length;
}
