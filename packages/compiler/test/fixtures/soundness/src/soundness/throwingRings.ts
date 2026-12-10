import { startQuery } from '../graphql';

// Calls between the query start and a hoisted value that may throw (`1n / d`), through functions that throw five calls
// down, or in a ring of functions that call each other (SOUNDNESS.md, callMayThrow). Hoisted, the value runs where the
// query starts, before the call: DeepBefore(-1, 0n) would throw a RangeError where the source throws 'negative'.

function level5(n: number): number {
  if (n < 0) throw new Error('negative');
  return n;
}
function level4(n: number): number {
  return level5(n) + 1;
}
function level3(n: number): number {
  return level4(n) + 1;
}
function level2(n: number): number {
  return level3(n) + 1;
}
function level1(n: number): number {
  return level2(n) + 1;
}

/** Five calls down: was taken not to throw past four, and hoisted. */
export function DeepBefore(n: number, d: bigint) {
  const q = startQuery();
  const depth = level1(n);
  return [depth, q.todos({ limit: 1n / d > 0n ? 1 : 2 }).length];
}

// A ring: a request, its answer, a retry of the request. `Answer` starts a query, calls `request` again, and throws
// after its value.
function request(n: number, d: bigint): number {
  return n > 0 ? Answer(n - 1, d) : 0;
}

/** Into the ring from outside: `request` throws, as `Answer` does. */
export function RingBefore(n: number, d: bigint) {
  const q = startQuery();
  const got = request(n, d);
  return [got, q.todos({ limit: 1n / d > 0n ? 1 : 2 }).length];
}

/**
 * Its `request(n, d)` throws as the ring does. Was hoisted: RingBefore's walk reached that call while `request` was
 * still being walked, took it not to throw, and kept that.
 */
export function Answer(n: number, d: bigint): number {
  const q = startQuery();
  const got = request(n, d);
  const count = q.todos({ limit: 1n / d > 0n ? 1 : 2 }).length;
  if (got > 9) throw new Error('too many');
  return got + count;
}

// A ring that throws nowhere: the value is a variable of the query, as before.
function ping(n: number): number {
  return n > 0 ? pong(n - 1) : 0;
}
function pong(n: number): number {
  return n > 0 ? ping(n - 1) : 1;
}

export function QuietRingBefore(n: number, d: bigint) {
  const q = startQuery();
  const got = ping(n);
  return [got, q.todos({ limit: 1n / d > 0n ? 1 : 2 }).length];
}
