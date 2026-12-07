import { startQuery } from '../graphql';

// The same writes where a path does lead from them to the read: still errors.

export function FinallyFallsThrough(p: { limit: number; disabled: boolean }) {
  const q = startQuery();
  if (p.disabled) {
    try {
      p.disabled = false;
    } finally {
      p.limit++;
    }
  }
  return q.todos({ limit: p.limit }).length;
}

export function SameBranch(p: { limit: number; hidden: boolean }) {
  const q = startQuery();
  if (p.hidden) {
    p.limit++;
    return q.todos({ limit: p.limit }).length;
  }
  return 0;
}

export function SameIndex(p: { rows: { limit: number }[] }) {
  const q = startQuery();
  p.rows[0]!.limit++;
  return q.todos({ limit: p.rows[0]!.limit }).length;
}

export function HandlerRunNow(p: { limit: number }) {
  const q = startQuery();
  const onClick = () => {
    p.limit++;
  };
  onClick();
  return q.todos({ limit: p.limit }).length;
}

export function SwitchFallthrough(p: { limit: number }, branch: 'a' | 'b') {
  const q = startQuery();
  switch (branch) {
    case 'a':
      p.limit++;
    case 'b':
      return q.todos({ limit: p.limit }).length;
  }
}

// Out of an inner loop: the outer one reads again.
export function InnerLoopBreak(p: { limit: number }, rounds: number) {
  const q = startQuery();
  let total = 0;
  for (let round = 0; round < rounds; round++) {
    total += q.todos({ limit: p.limit }).length;
    for (;;) {
      p.limit++;
      break;
    }
  }
  return total;
}

export function SwitchInLoop(p: { limit: number }, branches: ('a' | 'b')[]) {
  const q = startQuery();
  let total = 0;
  for (const branch of branches) {
    switch (branch) {
      case 'a':
        p.limit++;
        break;
      case 'b':
        total += q.todos({ limit: p.limit }).length;
    }
  }
  return total;
}

export function LoopContinue(p: { limit: number }, rounds: number) {
  const q = startQuery();
  let total = 0;
  for (let round = 0; round < rounds; round++) {
    if (round === 0) {
      p.limit++;
      continue;
    }
    total += q.todos({ limit: p.limit }).length;
  }
  return total;
}

export function LabelledContinue(p: { limit: number }, rounds: number) {
  const q = startQuery();
  let total = 0;
  outer: for (let round = 0; round < rounds; round++) {
    if (round > 0) total += q.todos({ limit: p.limit }).length;
    for (const step of [round]) {
      p.limit += step;
      continue outer;
    }
  }
  return total;
}

export function DoWhileContinue(p: { limit: number }, rounds: number) {
  const q = startQuery();
  let total = 0;
  let round = 0;
  do {
    if (round > 0) total += q.todos({ limit: p.limit }).length;
    p.limit++;
    continue;
  } while (++round < rounds);
  return total;
}

// A `finally` runs as `break` leaves the `try`, and reads.
export function BreakFinally(p: { limit: number }, leave: boolean) {
  const q = startQuery();
  let total = 0;
  block: {
    try {
      if (leave) {
        p.limit++;
        break block;
      }
    } finally {
      total = q.todos({ limit: p.limit }).length;
    }
  }
  return total;
}

// Out of a labelled block that does not hold the read: on to it.
export function LabelBreakToRead(p: { limit: number }, leave: boolean) {
  const q = startQuery();
  block: {
    if (leave) {
      p.limit++;
      break block;
    }
  }
  return q.todos({ limit: p.limit }).length;
}
