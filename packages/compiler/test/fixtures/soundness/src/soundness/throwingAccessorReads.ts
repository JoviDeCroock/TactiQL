import { startQuery } from '../graphql';

// A getter of the project runs on any read of its property, however written (QA13 #1, #2): by a key, a constant's key,
// an object's spread, a pattern, a rest element, an assignment's pattern. A value hoisted past one that throws gets
// TACTIQL1015, as past `broken.count`. So does `x == undefined` where `undefined` is a parameter (#3), and a spread of a
// class of the project that extends Array (#4).
const broken = {
  get count(): number {
    throw new Error('count getter');
  },
};

export function BracketGetter(divisor: bigint) {
  const query = startQuery();
  const count = broken['count'];
  return [count, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

const key = 'count';

export function ConstantKeyGetter(divisor: bigint) {
  const query = startQuery();
  const count = broken[key];
  return [count, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function ObjectSpreadGetter(divisor: bigint) {
  const query = startQuery();
  const copy = { ...broken };
  return [copy.count, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function DestructureGetter(divisor: bigint) {
  const query = startQuery();
  const { count } = broken;
  return [count, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function RestGetter(divisor: bigint) {
  const query = startQuery();
  const { ...rest } = broken;
  return [rest.count, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function AssignedPatternGetter(divisor: bigint) {
  let count = 0;
  const query = startQuery();
  ({ count } = broken);
  return [count, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

export function ShadowedUndefined(value: number | { valueOf(): number }, divisor: bigint, undefined: number) {
  const query = startQuery();
  const equal = value == undefined;
  return [equal, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}

class Items extends Array<number> {
  override [Symbol.iterator](): ArrayIterator<number> {
    throw new Error('iterator');
  }
}

export function SubclassSpread(divisor: bigint) {
  const items = new Items();
  const query = startQuery();
  const copy = [...items];
  return [copy.length, query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length];
}
