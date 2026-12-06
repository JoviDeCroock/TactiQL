import { startQuery } from '../graphql';

// The stale arguments of the last review that compiled on the branch it reviewed:
// each changes a value after the query starts through a write the analysis did not
// see then. (Its bracket method call and array-pattern and returned aliases were
// rejected there already.) The guard of `BracketGuard` is not hoisted.

// B1: a literal bracket call of an array method with a callback, and of a method.
export function BracketForEach(items: { n: number }[]) {
  const q = startQuery();
  items['forEach']((item) => item.n++);
  return q.todos({ limit: items[0]!.n }).length;
}

class Settings {
  show = false;
  toggle() {
    this.show = true;
  }
}

export function BracketGuard() {
  const p = new Settings();
  const q = startQuery();
  p['toggle']();
  return p.show ? q.todo({ id: '1' })!.text : null;
}

// B3: a write to an explicit argument after a spread one.
function bumpLast(_first: { n: number }, last: { n: number }) {
  last.n++;
}

export function SpreadThenExplicit(p: { n: number }) {
  const first: [{ n: number }] = [{ n: 1 }];
  const q = startQuery();
  bumpLast(...first, p);
  return q.todos({ limit: p.n }).length;
}

// B4: a callback that writes, in a property or returned by a helper.
function visitWith(o: { n: number }, options: { cb: (v: { n: number }) => void }) {
  options.cb(o);
}

export function CallbackInObject(p: { n: number }) {
  const q = startQuery();
  visitWith(p, { cb: (v) => v.n++ });
  return q.todos({ limit: p.n }).length;
}

function makeBump() {
  return (v: { n: number }) => v.n++;
}

function visit(o: { n: number }, cb: (v: { n: number }) => void) {
  cb(o);
}

export function CallbackReturned(p: { n: number }) {
  const q = startQuery();
  visit(p, makeBump());
  return q.todos({ limit: p.n }).length;
}

// B5: an async function's write after its first await, started before the query.
async function bumpLater(p: { n: number }) {
  await Promise.resolve();
  p.n++;
}

export async function UncaughtAsync(p: { n: number }) {
  void bumpLater(p);
  const q = startQuery();
  await Promise.resolve();
  return q.todos({ limit: p.n }).length;
}

// B6: a constructor.
class Bump {
  constructor(p: { n: number }) {
    p.n++;
  }
}

export function Constructor(p: { n: number }) {
  const q = startQuery();
  new Bump(p);
  return q.todos({ limit: p.n }).length;
}
