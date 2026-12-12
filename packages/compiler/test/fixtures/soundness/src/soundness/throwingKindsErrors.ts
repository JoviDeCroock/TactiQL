import { startQuery } from '../graphql';

// The unsound neighbours of throwingKinds.ts (QA12 #2, #3): code that may throw runs before a
// value that may throw too, which the query would compute first, throwing its error in place of
// the one the code throws. Each is TACTIQL1015. A template converts an object (its toString runs),
// a pattern takes what `!` says is there, a spread and for...of run an iterator, and a parameter's
// default is run as the function's code, in a ring or not.
export function Template(value: { toString(): string }, divisor: bigint) {
  const query = startQuery();
  const text = `input: ${value}`;
  return [text, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function Destructure(value: { x: number } | null, divisor: bigint) {
  const query = startQuery();
  const { x } = value!;
  return [x, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function Spread(value: Iterable<number>, divisor: bigint) {
  const query = startQuery();
  const items = [...value];
  return [items, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function ForOf(value: Iterable<number>, divisor: bigint) {
  const query = startQuery();
  for (const _ of value) break;
  return query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length;
}

function enter(depth: number): number {
  return depth > 0 ? peer(depth - 1) : 0;
}

function peer(depth: number, value = JSON.parse('invalid') as number): number {
  return depth > 0 ? enter(depth - 1) : value;
}

export function DefaultInRing(divisor: bigint) {
  const query = startQuery();
  const value = enter(1);
  return [value, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

function parsed(text: string, value = JSON.parse(text) as number) {
  return value;
}

export function DefaultDirect(text: string, divisor: bigint) {
  const query = startQuery();
  const value = parsed(text);
  return [value, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

// QA12's neighbours that were already refused or are refused now: an optional call of a method, a bigint raised to
// what may be negative.
export function Optional(value: { read(): number } | null, divisor: bigint) {
  const query = startQuery();
  const read = value?.read();
  return [read, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function BigIntPower(value: bigint, divisor: bigint) {
  const query = startQuery();
  const total = 2n ** value;
  return [total, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}
