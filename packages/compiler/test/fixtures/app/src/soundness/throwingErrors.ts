import { startQuery } from '../graphql';

// A loop body may not run at all: the value cannot be guarded where the query starts.
export function InLoop(n: bigint) {
  const q = startQuery();
  for (const on of [false]) {
    if (!on) continue;
    return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
  }
  return 0;
}

function check(n: bigint) {
  return n !== 0n;
}

// The guard is a call, which cannot run where the query starts.
export function CalledGuard(n: bigint) {
  const q = startQuery();
  if (check(n)) return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
  return 0;
}

// The source catches what the division throws; where the query starts nothing would.
export function Caught(n: bigint) {
  const q = startQuery();
  try {
    return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
  } catch {
    return 0;
  }
}

// An exit the compiler does not read as a guard.
export function NestedExit(n: bigint, p: { a: boolean; b: boolean }) {
  const q = startQuery();
  if (p.a) {
    if (p.b) return 0;
  }
  return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}
