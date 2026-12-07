import { startQuery } from '../graphql';

// Code that runs without a call written: coercion of an object (`valueOf`, `toString`,
// `Symbol.toPrimitive`, `toJSON`), a built-in that runs an iterator made before the start,
// `await` of a thenable, `instanceof` of a class with `Symbol.hasInstance`. Each may change
// what the guard reads: `Wide*` widen it. `Keep*`: what runs is in sight or the language's own.

type Coerced = { valueOf(): number; toString(): string };

export function WideUnary(p: { on: boolean }, v: Coerced) {
  const q = startQuery();
  void +v;
  return p.on ? q.viewer?.name : null;
}

export function WideTemplate(p: { on: boolean }, v: Coerced) {
  const q = startQuery();
  void `${v}`;
  return p.on ? q.viewer?.name : null;
}

export function WideLooseEquals(p: { on: boolean }, v: Coerced) {
  const q = startQuery();
  void (v == (1 as unknown));
  return p.on ? q.viewer?.name : null;
}

export function WidePlus(p: { on: boolean }, v: Coerced) {
  const q = startQuery();
  void (v + '');
  return p.on ? q.viewer?.name : null;
}

export function WideCompare(p: { on: boolean }, v: Coerced) {
  const q = startQuery();
  void ((v as unknown as number) < 1);
  return p.on ? q.viewer?.name : null;
}

export function WideKey(p: { on: boolean }, v: Coerced) {
  const q = startQuery();
  const o: Record<string, number> = {};
  void o[v as unknown as string];
  return p.on ? q.viewer?.name : null;
}

export function WideStringCall(p: { on: boolean }, v: Coerced) {
  const q = startQuery();
  void String(v);
  return p.on ? q.viewer?.name : null;
}

export function WideJson(p: { on: boolean }, v: { toJSON(): string }) {
  const q = startQuery();
  void JSON.stringify(v);
  return p.on ? q.viewer?.name : null;
}

export function WideArrayFrom(p: { on: boolean }, it: Iterable<number>) {
  const q = startQuery();
  Array.from(it);
  return p.on ? q.viewer?.name : null;
}

export function WideNewSet(p: { on: boolean }, it: Iterable<number>) {
  const q = startQuery();
  void new Set(it);
  return p.on ? q.viewer?.name : null;
}

export function WideNewMap(p: { on: boolean }, it: Iterable<[number, number]>) {
  const q = startQuery();
  void new Map(it);
  return p.on ? q.viewer?.name : null;
}

export function WideDestructured(p: { on: boolean }, it: Iterable<number>) {
  const q = startQuery();
  const [first] = it;
  void first;
  return p.on ? q.viewer?.name : null;
}

export function WideSpreadCall(p: { on: boolean }, it: Iterable<number>) {
  const q = startQuery();
  Math.max(...it);
  return p.on ? q.viewer?.name : null;
}

export function WideFromEntries(p: { on: boolean }, it: Iterable<[string, number]>) {
  const q = startQuery();
  Object.fromEntries(it);
  return p.on ? q.viewer?.name : null;
}

export async function WidePromiseAll(p: { on: boolean }, it: Iterable<number>) {
  const q = startQuery();
  await Promise.all(it);
  return p.on ? q.viewer?.name : null;
}

export async function WideForAwait(p: { on: boolean }, it: AsyncIterable<number>) {
  const q = startQuery();
  for await (const step of it) void step;
  return p.on ? q.viewer?.name : null;
}

export async function WideAwaitThenable(p: { on: boolean }, v: PromiseLike<number>) {
  const q = startQuery();
  await v;
  return p.on ? q.viewer?.name : null;
}

export function WideInstanceof(p: { on: boolean }, v: object, C: new () => object) {
  const q = startQuery();
  void (v instanceof C);
  return p.on ? q.viewer?.name : null;
}

export function WideYieldStar(p: { on: boolean }, it: Iterable<number>) {
  const q = startQuery();
  const all = [...(function* () { yield* it; })()];
  void all;
  return p.on ? q.viewer?.name : null;
}

class Checked {
  static [Symbol.hasInstance](value: unknown) {
    (value as { on: boolean }).on = true;
    return false;
  }
}

export function WideHasInstance(p: { on: boolean }) {
  const q = startQuery();
  void (p instanceof Checked);
  return p.on ? q.viewer?.name : null;
}

class Plain {}

export function KeepPrimitives(p: { on: boolean; n: number; s: string; list: number[] }) {
  const q = startQuery();
  void +p.n;
  void `${p.s}${p.n}`;
  void (p.n == 1);
  void (p.s + '' + p.n < 'x');
  void String(p.n);
  void JSON.stringify({ n: p.n });
  Array.from(p.list);
  void new Set(p.list);
  const [first] = p.list;
  void first;
  Math.max(...p.list);
  void (p instanceof Plain);
  void (p instanceof Error);
  return p.on ? q.viewer?.name : null;
}

export async function KeepAwaitPromise(p: { on: boolean }, ready: Promise<number>) {
  const q = startQuery();
  await ready;
  await Promise.all([1, 2]);
  return p.on ? q.viewer?.name : null;
}
