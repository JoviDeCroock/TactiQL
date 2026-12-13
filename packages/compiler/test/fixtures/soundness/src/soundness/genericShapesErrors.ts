import { startQuery } from '../graphql';

// Uses of the data in a generic helper that read or list every field it has, or go where nothing follows: said at the call.

function keysOf<T extends object>(xs: readonly T[]) {
  return xs.map((x) => Object.keys(x));
}
export function Keys() {
  return keysOf(startQuery().todos({ limit: 2 }));
}
function valuesOf<T extends object>(xs: readonly T[]) {
  return xs.map((x) => Object.values(x));
}
export function Values() {
  return valuesOf(startQuery().todos({ limit: 2 }));
}
function entriesOf<T extends object>(xs: readonly T[]) {
  return xs.map((x) => Object.entries(x));
}
export function Entries() {
  return entriesOf(startQuery().todos({ limit: 2 }));
}
function serialize<T>(xs: readonly T[]) {
  return xs.map((x) => JSON.stringify(x));
}
export function Serialize() {
  return serialize(startQuery().todos({ limit: 2 }));
}
function fieldNames<T extends object>(xs: readonly T[]) {
  return xs.map((x) => {
    const keys: string[] = [];
    for (const key in x) keys.push(key);
    return keys;
  });
}
export function ForIn() {
  return fieldNames(startQuery().todos({ limit: 2 }));
}

// Two helpers that call each other with the data: not followed.
function ping<T, K extends keyof T>(xs: readonly T[], key: K, n: number): unknown {
  return n ? pong(xs, key, n - 1) : xs.map((x) => x[key]);
}
function pong<T, K extends keyof T>(xs: readonly T[], key: K, n: number): unknown {
  return ping(xs, key, n);
}
export function PingPong() {
  return ping(startQuery().todos({ limit: 2 }), 'text', 2);
}
