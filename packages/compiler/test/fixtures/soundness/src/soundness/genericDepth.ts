import { startQuery } from '../graphql';

// The data handed on through a chain of generic helpers: followed six deep, and said past the depth the compiler follows,
// whichever call the module makes first (genericDepthShallow.ts makes them in the other order).

export function readAll<T, K extends keyof T>(xs: readonly T[], key: K) {
  return xs.map((x) => x[key]);
}
export function deep0<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep1(xs, key);
}
export function deep1<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep2(xs, key);
}
export function deep2<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep3(xs, key);
}
export function deep3<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep4(xs, key);
}
export function deep4<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep5(xs, key);
}
export function deep5<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep6(xs, key);
}
export function deep6<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep7(xs, key);
}
export function deep7<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep8(xs, key);
}
export function deep8<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep9(xs, key);
}
export function deep9<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep10(xs, key);
}
export function deep10<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep11(xs, key);
}
export function deep11<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep12(xs, key);
}
export function deep12<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep13(xs, key);
}
export function deep13<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep14(xs, key);
}
export function deep14<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep15(xs, key);
}
export function deep15<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep16(xs, key);
}
export function deep16<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return deep17(xs, key);
}
export function deep17<T, K extends keyof T>(xs: readonly T[], key: K): T[K][] {
  return readAll(xs, key);
}
export function DeepFirst() {
  return [deep0(startQuery().todos({ limit: 2 }), 'done'), deep12(startQuery().todos({ limit: 3 }), 'text')];
}

// Many uses of the data after a read by the call's key: the read is still selected.
function spreadMany<T, K extends keyof T>(xs: readonly T[], key: K) {
  const text = xs[0]![key];
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  void { ...xs[0]! };
  return text;
}
export function ManyUses() {
  return spreadMany(startQuery().todos({ limit: 2 }), 'text');
}
function keysMany<T, K extends keyof T>(xs: readonly T[], key: K) {
  const field = xs[0]![key];
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  Object.keys(xs[0]! as object);
  return field;
}
export function ManyWholeUses() {
  return keysMany(startQuery().todos({ limit: 2 }), 'text');
}
