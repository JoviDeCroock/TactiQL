import { startQuery } from '../graphql';
import { useCallback, useEffect, useMemo, useReducer, useState, useSyncExternalStore, useThing } from './hooks';
import { sharedHooks } from './sharedHooks';
import { install } from './sharedHooksInstall';

// A call widens the guards around it when it runs, or is handed, a function whose code
// is not in the project (or one of the project's that runs such code): `f` comes from
// out of sight and turns `p.on` on, so `viewer` is selected whatever `p.on` was at the start.
interface P {
  on: boolean;
}
interface Ext {
  iter(f: () => void): Iterable<number>;
  sub<T>(base: new () => T, f: () => void): T;
}
class Base {
  run() {}
}
class Runner {
  go() {}
}
class HandedRunner extends Runner {
  private readonly f: () => void;
  constructor(f: () => void) {
    super();
    this.f = f;
  }
  override go() {
    this.f();
  }
}
function noop() {}
function quiet() {}

export function HiddenForEach(p: P, f: () => void) {
  const q = startQuery();
  [1].forEach(f);
  return p.on ? q.viewer?.name : null;
}

export function HiddenMap(p: P, f: () => void) {
  const q = startQuery();
  void [1].map(f);
  return p.on ? q.viewer?.name : null;
}

export function HiddenFilter(p: P, f: () => boolean) {
  const q = startQuery();
  void [1].filter(f);
  return p.on ? q.viewer?.name : null;
}

export function HiddenSort(p: P, f: () => number) {
  const q = startQuery();
  void [1, 2].sort(f);
  return p.on ? q.viewer?.name : null;
}

export function HiddenFrom(p: P, f: () => void) {
  const q = startQuery();
  void Array.from([1], f);
  return p.on ? q.viewer?.name : null;
}

export function HiddenReplace(p: P, f: () => string) {
  const q = startQuery();
  void 'a'.replace(/a/, f);
  return p.on ? q.viewer?.name : null;
}

export function HiddenMapForEach(p: P, f: () => void) {
  const q = startQuery();
  new Map([[1, 1]]).forEach(f);
  return p.on ? q.viewer?.name : null;
}

export function HiddenReviver(p: P, f: () => void) {
  const q = startQuery();
  void JSON.parse('{"a":1}', (_key, value) => {
    f();
    return value;
  });
  return p.on ? q.viewer?.name : null;
}

export function HiddenExecutor(p: P, f: () => void) {
  const q = startQuery();
  void new Promise<void>((resolve) => {
    f();
    resolve();
  });
  return p.on ? q.viewer?.name : null;
}

export function HiddenPromise(p: P, f: () => void) {
  const q = startQuery();
  void new Promise(f);
  return p.on ? q.viewer?.name : null;
}

export function HiddenLet(p: P, f: () => void) {
  const q = startQuery();
  let g: () => void = noop;
  g = f;
  g();
  return p.on ? q.viewer?.name : null;
}

export function HiddenLetBranch(p: P, f: () => void) {
  const q = startQuery();
  let g: () => void = noop;
  if (p) g = f;
  g();
  return p.on ? q.viewer?.name : null;
}

export function HiddenLetDestructured(p: P, f: () => void) {
  const q = startQuery();
  let g = noop;
  [g] = [f];
  g();
  return p.on ? q.viewer?.name : null;
}

export function HiddenProperty(p: P, f: () => void) {
  const q = startQuery();
  const o = { g: noop as () => void };
  o.g = f;
  o.g();
  return p.on ? q.viewer?.name : null;
}

export function HiddenIterable(p: P, f: () => void, ext: Ext) {
  const q = startQuery();
  for (const _ of ext.iter(f)) void _;
  return p.on ? q.viewer?.name : null;
}

export function HiddenSpread(p: P, f: () => void, ext: Ext) {
  const q = startQuery();
  void [...ext.iter(f)];
  return p.on ? q.viewer?.name : null;
}

export function HiddenDestructuredIterable(p: P, f: () => void, ext: Ext) {
  const q = startQuery();
  const [first] = ext.iter(f);
  void first;
  return p.on ? q.viewer?.name : null;
}

export function HiddenStaticBlock(p: P, f: () => void) {
  const q = startQuery();
  class A {
    static {
      f();
    }
  }
  void A;
  return p.on ? q.viewer?.name : null;
}

export function HiddenStaticField(p: P, f: () => void) {
  const q = startQuery();
  class A {
    static x = f();
  }
  void A;
  return p.on ? q.viewer?.name : null;
}

export function HiddenOverridden(p: P, f: () => void, ext: Ext) {
  const q = startQuery();
  const b: Base = ext.sub(Base, f);
  b.run();
  return p.on ? q.viewer?.name : null;
}

export function HiddenProjectOverride(p: P, f: () => void) {
  const runners: Runner[] = [new Runner(), new HandedRunner(f)];
  const q = startQuery();
  for (const runner of runners) runner.go();
  return p.on ? q.viewer?.name : null;
}

// A property another module reassigns (`sharedHooks.run = f` in sharedHooksInstall.ts).
export function HiddenForeignProperty(p: P, f: () => void) {
  install(f);
  const q = startQuery();
  sharedHooks.run();
  return p.on ? q.viewer?.name : null;
}

export function HiddenThenable(p: P, f: () => void) {
  const q = startQuery();
  const o = {
    get then() {
      f();
      return undefined;
    },
  };
  void Promise.resolve(o);
  return p.on ? q.viewer?.name : null;
}

export function HiddenDispatch(p: P, f: () => void) {
  const q = startQuery();
  const target = new EventTarget();
  target.addEventListener('x', f);
  target.dispatchEvent(new Event('x'));
  return p.on ? q.viewer?.name : null;
}

export function HiddenToJson(p: P, f: () => void) {
  const q = startQuery();
  JSON.stringify({
    toJSON() {
      f();
      return 1;
    },
  });
  return p.on ? q.viewer?.name : null;
}

export function HiddenMemo(p: P, f: () => void) {
  const q = startQuery();
  useMemo(f, []);
  return p.on ? q.viewer?.name : null;
}

export function HiddenMemoInline(p: P, f: () => void) {
  const q = startQuery();
  useMemo(() => {
    f();
    return 1;
  }, []);
  return p.on ? q.viewer?.name : null;
}

export function HiddenState(p: P, f: () => void) {
  const q = startQuery();
  useState(f);
  return p.on ? q.viewer?.name : null;
}

export function HiddenReducer(p: P, f: () => number) {
  const q = startQuery();
  useReducer((state: number) => state, 0, f);
  return p.on ? q.viewer?.name : null;
}

export function HiddenStore(p: P, f: () => number) {
  const q = startQuery();
  useSyncExternalStore(() => quiet, f);
  return p.on ? q.viewer?.name : null;
}

export function HiddenLibraryHook(p: P, f: () => void) {
  const q = startQuery();
  useThing(f);
  return p.on ? q.viewer?.name : null;
}

// What does not widen: a callback written in place that runs nothing out of sight, a
// function of the project that does nothing, a built-in given no function, one that
// keeps the function, or calls it later, a hook that runs it after rendering.
export function KeptInline(p: P) {
  const q = startQuery();
  [1].forEach(() => undefined);
  return p.on ? q.viewer?.name : null;
}

export function KeptSeen(p: P) {
  const q = startQuery();
  [1].forEach(noop);
  let g = noop;
  g = quiet;
  g();
  return p.on ? q.viewer?.name : null;
}

export function KeptNoFunction(p: P) {
  const q = startQuery();
  void [3, 1].sort();
  void JSON.stringify({ a: 1 });
  return p.on ? q.viewer?.name : null;
}

export function KeptStored(p: P, f: () => void) {
  const q = startQuery();
  const list: (() => void)[] = [];
  list.push(f);
  return p.on ? q.viewer?.name : null;
}

export function KeptLater(p: P, f: () => void) {
  const q = startQuery();
  queueMicrotask(f);
  useEffect(f, []);
  useCallback(f, []);
  return p.on ? q.viewer?.name : null;
}
