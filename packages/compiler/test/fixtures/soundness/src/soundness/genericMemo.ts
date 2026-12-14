import { startQuery } from '../graphql';

// A memoizing wrapper handed to a list's item method: its callback takes the item by the wrapper's type parameter. Where
// the callback only keys the wrapper's own Map or WeakMap with it and hands it to the typed function the wrapper is
// given, what that function's parameter type reads is selected. Any other use is TACTIQL1007 at the call.

function memo<T, R>(fn: (arg: T) => R): (arg: T) => R {
  const cache = new Map<T, R>();
  return (arg: T) => {
    if (!cache.has(arg)) cache.set(arg, fn(arg));
    return cache.get(arg)!;
  };
}
function weakMemo<T extends object, R>(fn: (arg: T) => R): (arg: T) => R {
  const cache = new WeakMap<T, R>();
  return (arg: T) => {
    const hit = cache.get(arg);
    if (hit !== undefined) return hit;
    const value = fn(arg);
    cache.set(arg, value);
    return value;
  };
}
export function MemoText() {
  return startQuery().todos({ limit: 2 }).map(memo((todo: { text: string }) => todo.text));
}
export function WeakMemoDone() {
  return startQuery().todos({ limit: 2 }).filter(weakMemo((todo: { done: boolean }) => todo.done)).length;
}

// Keyed by a string made of the whole item.
function memoJson<T, R>(fn: (arg: T) => R): (arg: T) => R {
  const cache = new Map<string, R>();
  return (arg: T) => {
    const key = JSON.stringify(arg);
    if (!cache.has(key)) cache.set(key, fn(arg));
    return cache.get(key)!;
  };
}
export function MemoJson() {
  return startQuery().todos({ limit: 2 }).map(memoJson((todo: { text: string }) => todo.text));
}
// A cache the module holds, which other code may read.
const shared = new Map<unknown, unknown>();
function memoShared<T, R>(fn: (arg: T) => R): (arg: T) => R {
  return (arg: T) => {
    if (!shared.has(arg)) shared.set(arg, fn(arg));
    return shared.get(arg) as R;
  };
}
export function MemoShared() {
  return startQuery().todos({ limit: 2 }).map(memoShared((todo: { text: string }) => todo.text));
}
// A cache whose keys are handed out.
export const dumps: (() => unknown[])[] = [];
function memoDumped<T, R>(fn: (arg: T) => R): (arg: T) => R {
  const cache = new Map<T, R>();
  dumps.push(() => [...cache.keys()]);
  return (arg: T) => {
    if (!cache.has(arg)) cache.set(arg, fn(arg));
    return cache.get(arg)!;
  };
}
export function MemoDumped() {
  return startQuery().todos({ limit: 2 }).map(memoDumped((todo: { text: string }) => todo.text));
}
// A wrapped function generic itself.
function textOf<T extends { text: string }>(todo: T) {
  return todo.text;
}
export function MemoGeneric() {
  return startQuery().todos({ limit: 2 }).map(memo(textOf));
}
