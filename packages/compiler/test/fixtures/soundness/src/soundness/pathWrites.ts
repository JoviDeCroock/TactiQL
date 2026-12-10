import { startQuery } from '../graphql';

// Writes that cannot change an argument before its read, on any path through the function:
// they compile, and the development check compares what the compiler cannot tell apart.

export function EarlyReturnFinally(p: { limit: number; disabled: boolean }) {
  const q = startQuery();
  if (p.disabled) {
    try {
      return 0;
    } finally {
      p.limit++;
    }
  }
  return q.todos({ limit: p.limit }).length;
}

export function ConditionalBranches(p: { limit: number; hidden: boolean }) {
  const q = startQuery();
  if (p.hidden) {
    p.limit++;
  } else {
    return q.todos({ limit: p.limit }).length;
  }
  return 0;
}

export function ConditionalExpression(p: { limit: number; hidden: boolean }) {
  const q = startQuery();
  return p.hidden ? p.limit++ : q.todos({ limit: p.limit }).length;
}

export function OtherNumericIndex(p: { rows: { limit: number }[] }, index: number) {
  const q = startQuery();
  if (index > 0) p.rows[index]!.limit++;
  return q.todos({ limit: p.rows[0]!.limit }).length;
}

export function OtherProvenIndex(p: { rows: { limit: number }[] }, index: 1 | 2) {
  const q = startQuery();
  p.rows[index]!.limit++;
  return q.todos({ limit: p.rows[0]!.limit }).length;
}

export function OtherMappedEntry(p: { rows: { limit: number }[] }, i: number) {
  const q = startQuery();
  p.rows.map((row, j) => {
    if (j === i && i > 0) row.limit++;
  });
  return q.todos({ limit: p.rows[0]!.limit }).length;
}

export function EventTiming(p: { limit: number }, el: HTMLElement) {
  const q = startQuery();
  el.onclick = () => {
    p.limit++;
  };
  return q.todos({ limit: p.limit }).length;
}

// A `break` after the write that leaves what the read is in: no way leads back to it.
export function LabelBreak(p: { limit: number }, leave: boolean) {
  const q = startQuery();
  block: {
    if (leave) {
      p.limit++;
      break block;
    }
    return q.todos({ limit: p.limit }).length;
  }
  return 0;
}

export function SwitchBreak(p: { limit: number }, branch: 'a' | 'b') {
  const q = startQuery();
  switch (branch) {
    case 'a':
      p.limit++;
      break;
    case 'b':
      return q.todos({ limit: p.limit }).length;
  }
  return 0;
}

export function LoopBreak(p: { limit: number }, rounds: number) {
  const q = startQuery();
  let total = 0;
  for (let round = 0; round < rounds; round++) {
    if (round > 0) {
      p.limit++;
      break;
    }
    total += q.todos({ limit: p.limit }).length;
  }
  return total;
}

export function DoWhileBreak(p: { limit: number }, leave: boolean) {
  const q = startQuery();
  do {
    if (leave) {
      p.limit++;
      break;
    }
    return q.todos({ limit: p.limit }).length;
  } while (false);
  return 0;
}

// Out of the switch, then on out of the function.
export function SwitchBreakReturn(p: { limit: number }, branch: 'a' | 'b') {
  const q = startQuery();
  if (branch === 'a') {
    switch (branch) {
      case 'a':
        p.limit++;
        break;
    }
    return 0;
  }
  return q.todos({ limit: p.limit }).length;
}
