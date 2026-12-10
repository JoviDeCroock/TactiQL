import { startQuery, type Query, type Todo } from '../graphql';

// Programs of the last review that are sound and compile.

type Box = { n: number };

// An async function that suspends before it writes: the read in the same tick comes first.
async function bump(p: Box) {
  await Promise.resolve();
  p.n++;
}

export async function Unawaited(p: Box) {
  const task = bump(p);
  const q = startQuery();
  const length = q.todos({ limit: p.n }).length;
  await task;
  return [length, p.n];
}

// Callbacks by a constant computed key, a getter that returns a callback, and from a helper.
function visitKeyed(o: { keyed: (t: Todo) => string }) {
  return o.keyed(startQuery().todos({ limit: 1 })[0]!);
}

const key = 'keyed' as const;

export function ComputedKey() {
  return visitKeyed({ [key](t) { return t.text; } });
}

function visitOverride(o: { over: (t: Todo) => string }) {
  return o.over(startQuery().todos({ limit: 1 })[0]!);
}

const over = 'over' as const;

export function ComputedKeyOverride() {
  return visitOverride({ ...{ over: (t: Todo) => t.author!.name }, [over]: (t) => t.text });
}

function visitHeld(o: { held: (t: Todo) => string }) {
  return o['held'](startQuery().todos({ limit: 1 })[0]!);
}

export function GetterAlias() {
  const local = (t: Todo) => t.text;
  return visitHeld({ get held() { return local; } });
}

function visitMethod(o: { method: (t: Todo) => string }) {
  return o['method'](startQuery().todos({ limit: 1 })[0]!);
}

export function GetterMethod() {
  const outer = { method(t: Todo) { return t.text; } };
  return visitMethod({ get method() { return outer.method; } });
}

function visitMade(o: { made: (t: Todo) => string }) {
  return o.made(startQuery().todos({ limit: 1 })[0]!);
}

function makeOptions() {
  return { made: (t: Todo) => t.text };
}

export function Returned() {
  return visitMade(makeOptions());
}

// Data through a generic index signature.
function wrap<T>(t: T): { [name: string]: T } {
  return { item: t };
}

export function IndexSignature(name: string) {
  const t = startQuery().todo({ id: '1' })!;
  return wrap(t)[name]!.text;
}

function wrapMixed<T>(t: T): { [name: string]: T | { text: string } } {
  return { item: t, other: { text: 'other' } };
}

export function IndexSignatureMixed(name: string) {
  const t = startQuery().todo({ id: '1' })!;
  return wrapMixed(t)[name]!.text;
}

// Callees in type assertions.
export function Asserted(n: number) {
  const q = startQuery();
  return [(q.todos as Query['todos'])({ limit: n }).length, (q.todos satisfies Query['todos'])({ limit: n }).length];
}
