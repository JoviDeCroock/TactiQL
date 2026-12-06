import { startQuery } from '../graphql';

// A visible getter that may throw runs before the read: a hoisted value that may throw
// must not run before it.
class Checked {
  get check(): number {
    throw new Error('checked first');
  }
}

export function AccessorThrows(n: bigint) {
  const o = new Checked();
  const q = startQuery();
  void o.check;
  return q.todos({ limit: n / n > 0n ? 1 : 2 }).length;
}
