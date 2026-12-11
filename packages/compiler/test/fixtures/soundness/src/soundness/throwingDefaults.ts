import { startQuery } from '../graphql';

// A parameter's default runs where a call leaves its argument out or may pass undefined (QA13 #5): walked for that
// call, not for every call of the function. `first(2, seed)` passes `second` its third argument, so `third`'s
// JSON.parse never runs there; `second(0, seed)` leaves it out, and so do a getter's, a tag's and an `apply`'s calls.
function first(depth: number, seed: string): number {
  return depth > 0 ? second(depth - 1, seed, 0) : 0;
}

function second(depth: number, seed: string, value = third(depth, seed)): number {
  return depth > 0 ? first(depth - 1, seed) : value;
}

function third(depth: number, seed: string): number {
  return depth > 0 ? first(depth - 1, seed) : JSON.parse(seed) as number;
}

export function AlwaysGiven(seed: string, divisor: bigint) {
  const query = startQuery();
  const value = first(2, seed);
  return [value, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function OmittedAndGiven(seed: string, divisor: bigint) {
  const query = startQuery();
  const supplied = first(2, seed);
  const omitted = second(0, seed);
  return [supplied, omitted, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function MaybeUndefined(seed: string, given: number | undefined, divisor: bigint) {
  const query = startQuery();
  const value = second(0, seed, given);
  return [value, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function Spread(seed: string, rest: [number?], divisor: bigint) {
  const query = startQuery();
  const value = second(0, seed, ...rest);
  return [value, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

function destructured({ value = JSON.parse('invalid') as number }: { value?: number }) { return value; }

export function Pattern(divisor: bigint) {
  const query = startQuery();
  const value = destructured({});
  return [value, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

const entry = { get count() { return second(0, 'invalid'); } };

export function GetterRing(divisor: bigint) {
  const query = startQuery();
  const value = entry.count;
  return [value, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

function tagged(_strings: TemplateStringsArray, value = second(0, 'invalid')) { return value; }

export function TaggedRing(divisor: bigint) {
  const query = startQuery();
  const value = tagged`ring`;
  return [value, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function TaggedGiven(divisor: bigint) {
  const query = startQuery();
  const value = tagged`ring ${1}`;
  return [value, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}
