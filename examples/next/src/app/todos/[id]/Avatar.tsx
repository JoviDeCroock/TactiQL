'use client';
import type { User } from '../../../graphql';

/**
 * A user's picture at a size: rendered at two sizes on one user by <Comments> (the first
 * commenter large above the list, every commenter small in its row), so the larger site reads
 * `avatar(size: 48)` under a response key of its own, which the compiler passes it.
 */
export function Avatar({ user, size }: { user: User; size: number }) {
  return <img className="avatar" src={user.avatar({ size })} alt={user.name} width={size} height={size} />;
}
