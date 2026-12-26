import { startQuery } from '../graphql';

// Compiles; the development check catches it. Each function makes another name for `p`
// (or its first element) in a way the compiler does not follow with certainty, writes
// `n` through it after the query starts, then reads `p.n` (or `p[0]!.n`): the value
// at the read is not the one the query was started with, and the check throws there
// (not in PromiseThen, whose callback runs after the read).

type Box = { n: number };

function* yielded(o: Box) {
  yield o;
}
class Holder {
  value: Box;
  constructor(value: Box) {
    this.value = value;
  }
}
function deeper(o: Box, depth: number): Box {
  return depth ? deeper(o, depth - 1) : o;
}
function bump(o: Box) {
  o.n++;
}
function visitHeld(o: Box, options: { cb: (v: Box) => void }) {
  options.cb(o);
}
class Counted {
  static last: Box = { n: 0 };
  previous = Counted.last.n++;
}

export function Generator(p: Box) { const q = startQuery(); for (const a of yielded(p)) a.n++; return q.todos({ limit: p.n }).length; }

export function ClassField(p: Box) { const q = startQuery(); new Holder(p).value.n++; return q.todos({ limit: p.n }).length; }

export function WeakReference(p: Box) { const q = startQuery(); new WeakRef(p).deref()!.n++; return q.todos({ limit: p.n }).length; }

export function GroupBy(p: Box) { const q = startQuery(); Object.groupBy([p], () => 'k').k![0]!.n++; return q.todos({ limit: p.n }).length; }

export function MapGroupBy(p: Box) { const q = startQuery(); Map.groupBy([p], () => 'k').get('k')![0]!.n++; return q.todos({ limit: p.n }).length; }

export function PromiseThen(p: Box) { const q = startQuery(); void Promise.resolve(p).then((a) => a.n++); return q.todos({ limit: p.n }).length; }

export function Iterator(p: Box) { const q = startQuery(); [p].values().next().value!.n++; return q.todos({ limit: p.n }).length; }

export function Recursive(p: Box) { const q = startQuery(); deeper(p, 3).n++; return q.todos({ limit: p.n }).length; }

export function Values(p: Box) { const q = startQuery(); Object.values({ a: p })[0]!.n++; return q.todos({ limit: p.n }).length; }

export function StoredThenRead(p: Box) { const q = startQuery(); const box = { a: { n: 0 } }; box.a = p; box.a.n++; return q.todos({ limit: p.n }).length; }

export function LetReplaced(p: Box) { const q = startQuery(); let a = { n: 0 }; if (p.n > 0) a = p; a.n++; return q.todos({ limit: p.n }).length; }

export function FieldInitializer(p: Box) { Counted.last = p; const q = startQuery(); new Counted(); return q.todos({ limit: p.n }).length; }

export function ApplyMethod(p: Box) { const q = startQuery(); Reflect.apply(bump, undefined, [p]); return q.todos({ limit: p.n }).length; }

export async function HandedByName(p: Box) { const q = startQuery(); await Promise.resolve(p).then(bump); return q.todos({ limit: p.n }).length; }

export function OtherArgument(p: Box, r: Box) { const q = startQuery(); bump(r); return q.todos({ limit: p.n }).length; }

export function OtherObject(p: Box, r: Box) { const q = startQuery(); visitHeld(r, { cb: (v) => v.n++ }); return q.todos({ limit: p.n }).length; }

export function AliasConcat(p: Box[]) { const q = startQuery(); p.concat([])[0]!.n++; return q.todos({ limit: p[0]!.n }).length; }

export function AliasDefault(p: Box[]) { const q = startQuery(); const { item = p[0]! } = {} as { item?: Box }; item.n++; return q.todos({ limit: p[0]!.n }).length; }

export function AliasFlat(p: Box[]) { const q = startQuery(); [p].flat()[0]!.n++; return q.todos({ limit: p[0]!.n }).length; }

export function AliasFrom(p: Box[]) { const q = startQuery(); Array.from(p)[0]!.n++; return q.todos({ limit: p[0]!.n }).length; }

export function AliasFromEntries(p: Box[]) { const q = startQuery(); Object.fromEntries([['key', p[0]!]]).key!.n++; return q.todos({ limit: p[0]!.n }).length; }

export function AliasGetter(p: Box[]) { const q = startQuery(); const obj = { get item() { return p[0]!; } }; obj.item.n++; return q.todos({ limit: p[0]!.n }).length; }

export function AliasMap(p: Box[]) { const q = startQuery(); new Map([['key', p[0]!]]).get('key')!.n++; return q.todos({ limit: p[0]!.n }).length; }

export function AliasObjectClone(p: Box[]) { const q = startQuery(); Object.assign({}, p)[0]!.n++; return q.todos({ limit: p[0]!.n }).length; }

export function AliasReduce(p: Box[]) { const q = startQuery(); p.reduce((all, el) => all.concat(el), [] as Box[])[0]!.n++; return q.todos({ limit: p[0]!.n }).length; }

export function AliasReduceSeed(p: Box[]) { const q = startQuery(); ([] as Box[]).reduce((acc) => acc, p[0]!).n++; return q.todos({ limit: p[0]!.n }).length; }

export function AliasReflect(p: Box[]) { const q = startQuery(); (Reflect.get(p, 0) as Box).n++; return q.todos({ limit: p[0]!.n }).length; }

export function AliasSet(p: Box[]) { const q = startQuery(); new Set(p).values().next().value!.n++; return q.todos({ limit: p[0]!.n }).length; }

export function AliasWithExisting(p: Box[]) { const q = startQuery(); p.with(1, { n: 7 })[0]!.n++; return q.todos({ limit: p[0]!.n }).length; }
