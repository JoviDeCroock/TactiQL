import { startQuery } from '../graphql';

// The stale arguments of an earlier review that compiled on the branch it reviewed:
// each changes a value after the query starts through a write the compiler sees now.
// (Its callbacks a helper runs with the object were caught at the read then; now they are
// TACTIQL1004: callbacksRunErrors.ts.) The guard of `BracketGuard` is not hoisted.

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
