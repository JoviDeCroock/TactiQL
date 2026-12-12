import { startQuery } from '../graphql';

// The unsound neighbours of throwingSyntax.ts: each value can throw where the query
// starts, and nothing keeps it from running there. Each is TACTIQL1015.
declare function assertPositive(value: unknown): asserts value;

function check(n: bigint) {
  if (n === 0n) throw new Error('zero input');
}

function checkAll(n: bigint) {
  check(n);
}

class Checked {
  constructor(n: bigint) {
    if (n === 0n) throw new Error('zero input');
  }
  check(n: bigint) {
    check(n);
  }
}

export function DivideZero(n: bigint) {
  const q = startQuery();
  for (let i = 0; i < 1; i++) return q.todos({ limit: n / 0n > 0n ? 1 : 2 }).length;
}

export function DivideVariable(n: bigint, m: bigint) {
  const q = startQuery();
  for (let i = 0; i < 1; i++) return q.todos({ limit: n / m > 0n ? 1 : 2 }).length;
}

export function PowerNegative(n: bigint) {
  const q = startQuery();
  for (let i = 0; i < 1; i++) return q.todos({ limit: n ** -1n > 0n ? 1 : 2 }).length;
}

export function InWithoutTypeof(p: { o: { n: number } | number }, n: bigint) {
  const q = startQuery();
  return 'n' in (p.o as object) && q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}

export function InNullableTypeof(p: { o: { n: number } | null }, n: bigint) {
  const q = startQuery();
  return typeof p.o === 'object' && 'n' in p.o! && q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}

export function AssertedBefore(n: bigint) {
  const q = startQuery();
  assertPositive(n);
  return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}

export function CheckedBefore(n: bigint) {
  const q = startQuery();
  check(n);
  return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}

export function CheckedThroughAnother(n: bigint) {
  const q = startQuery();
  checkAll(n);
  return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}

export function ConstructedBefore(n: bigint) {
  const q = startQuery();
  new Checked(n);
  return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}

export function MethodBefore(n: bigint, checker: Checked) {
  const q = startQuery();
  checker.check(n);
  return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}

export function CheckedInBlock(n: bigint, flag: boolean) {
  const q = startQuery();
  if (flag) {
    check(n);
    return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
  }
  return 0;
}
