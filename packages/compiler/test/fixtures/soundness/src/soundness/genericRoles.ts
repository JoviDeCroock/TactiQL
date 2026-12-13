import { startQuery } from '../graphql';

// A generic helper that moves the data into another place before it reads it: the read is still selected at the call.

function fromSet<T, K extends keyof T>(xs: readonly T[], key: K) {
  return [...new Set(xs)].map((x) => x[key]);
}
export function SetSpread() {
  return fromSet(startQuery().todos({ limit: 2 }), 'text');
}
function pass<U>(x: U) {
  return x;
}
function throughIdentity<T, K extends keyof T>(xs: readonly T[], key: K) {
  return xs.map((x) => pass(x)[key]);
}
export function Identity() {
  return throughIdentity(startQuery().todos({ limit: 2 }), 'text');
}
function fromMap<T, K extends keyof T>(xs: readonly T[], key: K) {
  const store = new Map<number, T>();
  store.set(0, xs[0]!);
  return store.get(0)?.[key];
}
export function MapGet() {
  return fromMap(startQuery().todos({ limit: 2 }), 'text');
}
function byDefault<T, K extends keyof T>(xs: readonly T[], key: K, list: readonly T[] = xs) {
  return list.map((x) => x[key]);
}
export function DefaultList() {
  return byDefault(startQuery().todos({ limit: 2 }), 'text');
}
function joined<T, K extends keyof T>(first: readonly T[], second: readonly T[], key: K) {
  return first.concat(second).map((x) => x[key]);
}
export function Concat() {
  return joined(startQuery().todos({ limit: 2 }), startQuery().todo({ id: 'a' }) ? startQuery().todos({ limit: 3 }) : [], 'text');
}
function readKey<T, K extends keyof T>(xs: readonly T[], key: K) {
  return xs.map((x) => x[key]);
}
function readDone<T, K extends keyof T>(xs: readonly T[], _key: K) {
  return xs.map((x) => x['done' as K]);
}
export function EitherCallee({ flag }: { flag: boolean }) {
  const fn = flag ? readKey : readDone;
  return fn(startQuery().todos({ limit: 2 }), 'text');
}
