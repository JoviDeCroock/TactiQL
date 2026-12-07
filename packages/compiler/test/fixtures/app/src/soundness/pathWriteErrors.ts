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
