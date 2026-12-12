import { startQuery } from '../graphql';

// Each way a write after the query starts can reach `p.n` (or the list's first
// element), along the syntactic axes the analysis classifies. Every read is TACTIQL1004.

type Box = { n: number };
class Counter {
  n = 1;
  bump() {
    this.n++;
  }
}
function bump(o: Box) {
  o.n++;
}
function identity<T>(o: T) {
  return o;
}
class Bump {
  constructor(o: Box) {
    o.n++;
  }
}
class Derived extends Bump {}
async function bumpLater(o: Box) {
  await Promise.resolve();
  o.n++;
}
function* bumpLazily(o: Box) {
  o.n++;
  yield;
}
function bumpLast(_a: Box, b: Box) {
  b.n++;
}

// Dotted vs bracket: a method, an array method with a callback.
export function MethodDotted() { const p = new Counter(); const q = startQuery(); p.bump(); return q.todos({ limit: p.n }).length; }
export function MethodBracket() { const p = new Counter(); const q = startQuery(); p['bump'](); return q.todos({ limit: p.n }).length; }
export function ForEachDotted(items: Box[]) { const q = startQuery(); items.forEach((item) => item.n++); return q.todos({ limit: items[0]!.n }).length; }
export function ForEachBracket(items: Box[]) { const q = startQuery(); items['forEach']((item) => item.n++); return q.todos({ limit: items[0]!.n }).length; }

// Object vs array pattern: a variable, a parameter, a rest parameter.
export function ObjectVariable(holder: { a: Box }) { const q = startQuery(); const { a } = holder; a.n++; return q.todos({ limit: holder.a.n }).length; }
export function ArrayVariable(items: Box[]) { const q = startQuery(); const [a] = items; a!.n++; return q.todos({ limit: items[0]!.n }).length; }
function bumpObject({ a }: { a: Box }) { a.n++; }
function bumpArray([a]: Box[]) { a!.n++; }
function bumpRest(...[a]: [Box]) { a.n++; }
export function ObjectParameter(holder: { a: Box }) { const q = startQuery(); bumpObject(holder); return q.todos({ limit: holder.a.n }).length; }
export function ArrayParameter(items: Box[]) { const q = startQuery(); bumpArray(items); return q.todos({ limit: items[0]!.n }).length; }
export function RestParameter(p: Box) { const q = startQuery(); bumpRest(p); return q.todos({ limit: p.n }).length; }

// Direct vs alias vs returned by a helper.
export function Direct(p: Box) { const q = startQuery(); p.n++; return q.todos({ limit: p.n }).length; }
export function Alias(p: Box) { const a = p; const q = startQuery(); a.n++; return q.todos({ limit: p.n }).length; }
export function Returned(p: Box) { const a = identity(p); const q = startQuery(); a.n++; return q.todos({ limit: p.n }).length; }

// Call vs new, with a constructor of its own or inherited.
export function Call(p: Box) { const q = startQuery(); bump(p); return q.todos({ limit: p.n }).length; }
export function New(p: Box) { const q = startQuery(); new Bump(p); return q.todos({ limit: p.n }).length; }
export function NewInherited(p: Box) { const q = startQuery(); new Derived(p); return q.todos({ limit: p.n }).length; }

// Sync vs async: started before the query, an async function writes after its await;
// a generator's body runs as it is iterated.
export async function AsyncNotAwaited(p: Box) { void bumpLater(p); const q = startQuery(); await Promise.resolve(); return q.todos({ limit: p.n }).length; }
export function Generator(p: Box) { const steps = bumpLazily(p); const q = startQuery(); steps.next(); return q.todos({ limit: p.n }).length; }

// After a spread argument. (Where a writing callback a helper runs sits: see callbacksRunErrors.ts.)
export function ExplicitAfterSpread(p: Box) { const first: [Box] = [{ n: 1 }]; const q = startQuery(); bumpLast(...first, p); return q.todos({ limit: p.n }).length; }
