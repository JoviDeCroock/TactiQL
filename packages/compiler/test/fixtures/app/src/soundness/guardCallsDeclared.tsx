import { startQuery } from '../graphql';
import { useMemo } from './hooks';
import { Opaque } from './opaqueComponent';

// Guards around code a library or a declaration holds. `Wide*`: a call that may change
// what the guard reads, which widens it. `Keep*`: nothing that runs can change it.

declare class Declared {
  constructor(held: unknown);
}

export function WideMemo(tick: () => void) {
  const o = useMemo(() => ({ on: false }), []);
  const q = startQuery();
  tick();
  return o.on ? q.viewer?.name : null;
}

export function WideDeclaredClass(p: { on: boolean }) {
  const q = startQuery();
  new Declared(p);
  return p.on ? q.viewer?.name : null;
}

class Plain {
  held: { on: boolean };
  constructor(held: { on: boolean }) {
    this.held = held;
  }
}

function twice(n: number) {
  return [n].map((x) => x * 2)[0];
}

function call(callback: () => void) {
  callback();
}

function relay(callback: () => void) {
  call(callback);
}

function* count() {
  yield 1;
}

export function KeepBuiltins(p: { on: boolean; list: number[] }) {
  const q = startQuery();
  Math.max(1, 2);
  new Error('x');
  void String.raw`x${1}`;
  for (const x of p.list) void x;
  for (const [key] of new Map<string, number>()) void key;
  return p.on ? q.viewer?.name : null;
}

export function KeepHelpers(p: { on: boolean }) {
  const q = startQuery();
  twice(2);
  call(() => {});
  relay(() => twice(1));
  new Plain({ on: true });
  for (const x of count()) void x;
  return p.on ? q.viewer?.name : null;
}

// A component the compiler does not follow runs its children after this one returns, not here.
export function KeepJsx(p: { on: boolean }, tick: () => void) {
  const q = startQuery();
  const element = <Opaque>{() => tick()}</Opaque>;
  return p.on ? [element, q.viewer?.name] : null;
}

export function KeepLocal(tick: () => void) {
  const o = { on: false, inner: { on: false } };
  const q = startQuery();
  tick();
  return o.on || o.inner.on ? q.viewer?.name : null;
}
