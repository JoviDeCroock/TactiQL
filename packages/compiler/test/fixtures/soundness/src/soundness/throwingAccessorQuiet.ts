import { startQuery } from '../graphql';

// The controls of throwingAccessorReads.ts: no getter runs, or none that throws, so the value is hoisted (QA13 #1–#4).
// A class's getter is its prototype's, which a spread does not read; an index getter added with Object.defineProperty is
// outside the model (SOUNDNESS.md), as a patched prototype is.
const plain = { count: 1 };

const counted = {
  get count(): number {
    return 1;
  },
};

class Box {
  get count(): number {
    throw new Error('prototype getter');
  }
}

export function PlainBracket(divisor: bigint) {
  const query = startQuery();
  const count = plain['count'];
  return [count, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function QuietGetter(divisor: bigint) {
  const query = startQuery();
  const { count } = counted;
  const copy = { ...counted };
  return [count + copy.count, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function ClassSpread(box: Box, divisor: bigint) {
  const query = startQuery();
  const copy = { ...box };
  return [copy, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function GlobalUndefined(value: number | null | undefined, divisor: bigint) {
  const query = startQuery();
  const equal = value == undefined;
  return [equal, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function ConstantIn(value: object, divisor: bigint) {
  const query = startQuery();
  const present = 'count' in value;
  return [present, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function OrdinaryOperators(limit: number, label: string | null, divisor: bigint) {
  const query = startQuery();
  const title = label ?? '';
  const count = limit > 0 ? limit : 0;
  const text = title + count;
  return [text, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function DefinedIndexGetter(divisor: bigint) {
  const list = [1];
  Object.defineProperty(list, '0', { get() { throw new Error('list getter'); } });
  const query = startQuery();
  const copy = [...list];
  return [copy[0], query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}
