import { startQuery } from '../graphql';

// The same writes, done before the query starts or to something else: the value sent
// is the one the source reads.

type Box = { n: number };
class Bump {
  constructor(o: Box) {
    o.n++;
  }
}
async function bumpLater(o: Box) {
  await Promise.resolve();
  o.n++;
}
async function bumpNow(o: Box) {
  o.n++;
  await Promise.resolve();
}
function visitHeld(o: Box, options: { cb: (v: Box) => void }) {
  options.cb(o);
}

export function NewBefore(p: Box) { new Bump(p); const q = startQuery(); return q.todos({ limit: p.n }).length; }
export async function AwaitedBefore(p: Box) { await bumpLater(p); const q = startQuery(); return q.todos({ limit: p.n }).length; }
// Written before its first await: done when the call returns.
export function AsyncBeforeAwait(p: Box) { void bumpNow(p); const q = startQuery(); return q.todos({ limit: p.n }).length; }
export function CallbackBefore(p: Box) { visitHeld(p, { cb: (v) => v.n++ }); const q = startQuery(); return q.todos({ limit: p.n }).length; }
// The overridden callback never runs.
export function CallbackOverridden(p: Box) { const q = startQuery(); visitHeld(p, { ...{ cb: (v: Box) => void v.n++ }, cb: () => {} }); return q.todos({ limit: p.n }).length; }
export function OtherObject(p: Box, r: Box) { const q = startQuery(); visitHeld(r, { cb: (v) => v.n++ }); return q.todos({ limit: p.n }).length; }
