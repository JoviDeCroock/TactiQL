import { startQuery, type User } from '../graphql';

function avatarOf(user: User, size: number) {
  return user.avatar({ size });
}

// The guard of a fragment argument is evaluated in the order it is written:
// `p.opts.size > 0` is only safe once `p.opts` is known to be there.
export function OperandOrder(p: { opts?: { size: number } }) {
  const q = startQuery();
  const viewer = q.viewer;
  if (p.opts && p.opts.size > 0) return viewer && avatarOf(viewer, p.opts.size);
  return null;
}

// Narrowed by an early exit the guard of the value does not mention.
export function NestedAfterExit(p?: { n: number }) {
  const q = startQuery();
  if (!p) return null;
  if (p.n > 0) {
    const viewer = q.viewer;
    if (viewer) return avatarOf(viewer, p.n);
  }
  return null;
}

// Narrowed by a `switch` the compiler does not read as a guard.
export function SwitchNarrowed(opts?: { kind: 'a'; size: number }) {
  const q = startQuery();
  switch (opts?.kind) {
    case 'a':
      return q.viewer?.avatar({ size: opts.size });
  }
  return null;
}

// Narrowed by a type guard, which is a call and cannot run where the query starts.
function isOn(p?: { on: boolean }): p is { on: boolean } {
  return !!p;
}

export function TypeGuardExit(p?: { on: boolean }) {
  const q = startQuery();
  if (!isOn(p)) return null;
  if (!p.on) return null;
  return q.viewer?.name;
}
