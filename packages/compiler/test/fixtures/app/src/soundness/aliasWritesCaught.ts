import { startQuery } from '../graphql';

// Compiles; the development check catches it. A `let` assigned another object on some
// ways to the write, and `p` on others: which object it holds at the write is not
// certain, so it compiles, and the check throws at the read when it was `p`.

type N = { n: number };

export function ReassignedConditionally(p: N, flag: boolean) {
  let alias = p;
  const q = startQuery();
  if (flag) alias = { n: 0 };
  alias.n = 2;
  return q.todos({ limit: p.n }).length;
}

export function ReassignedBack(p: N) {
  let alias: N = { n: 0 };
  const q = startQuery();
  alias = p;
  alias.n = 2;
  return q.todos({ limit: p.n }).length;
}

export function ReassignedInLoop(p: N) {
  let alias: N = { n: 0 };
  const q = startQuery();
  for (let i = 0; i < 2; i++) {
    alias.n = 2;
    alias = p;
  }
  return q.todos({ limit: p.n }).length;
}

export function ReassignedByClosure(p: N) {
  let alias = p;
  const reset = () => {
    alias = p;
  };
  const q = startQuery();
  alias = { n: 0 };
  reset();
  alias.n = 2;
  return q.todos({ limit: p.n }).length;
}
