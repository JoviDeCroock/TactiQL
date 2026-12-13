import { startQuery } from '../graphql';

// Uses of the data in a generic helper that read a field by the key the call gives, each selected.

// Computed destructuring by the key.
function destructure<T, K extends keyof T>(xs: readonly T[], key: K) {
  return xs.map((x) => {
    const { [key]: value } = x;
    return value;
  });
}
export function Destructure() {
  return destructure(startQuery().todos({ limit: 2 }), 'text');
}

// Whether a row has the field the key names: it has it only when it is selected.
function hasField<T extends object, K extends keyof T>(xs: readonly T[], key: K) {
  return xs.map((x) => Object.hasOwn(x, key));
}
export function HasOwn() {
  return hasField(startQuery().todos({ limit: 2 }), 'text');
}
function inField<T extends object, K extends keyof T>(xs: readonly T[], key: K) {
  return xs.map((x) => key in x);
}
export function In() {
  return inField(startQuery().todos({ limit: 2 }), 'done');
}

// A call of itself with another key: read by both keys.
function recurse<T, K extends keyof T>(xs: readonly T[], key: K, depth: number): T[K] {
  return depth ? recurse(xs, 'text' as K, depth - 1) : xs[0]![key];
}
export function Recurse() {
  return recurse(startQuery().todos({ limit: 2 }), 'done', 1);
}

// The data handed on to a method of a const object.
const inside = {
  pick<T, K extends keyof T>(items: readonly T[], key: K) {
    return items.map((x) => x[key]);
  },
};
function outside<T, K extends keyof T>(items: readonly T[], key: K) {
  return inside.pick(items, key);
}
export function ViaMethod() {
  return outside(startQuery().todos({ limit: 2 }), 'text');
}
