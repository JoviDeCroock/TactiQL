import { startQuery, type User } from './graphql';

function Avatar({ user, size }: { user: User; size: number }) {
  return user.avatar({ size });
}

// The early exit narrows `p.opts`; where the query starts it may still be missing.
export function EarlyExit(p: { opts?: { size: number } }) {
  const q = startQuery();
  const viewer = q.viewer;
  if (!p.opts) return null;
  return viewer && <Avatar user={viewer} size={p.opts.size} />;
}
