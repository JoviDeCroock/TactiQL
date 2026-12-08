'use client';
import type { User } from '../../graphql';

/** A client component: the size is a fragment argument, two sizes on one user read under two keys. */
export function Avatar({ user, size }: { user: User; size: number }) {
  return <img src={user.avatar({ size }) ?? ''} width={size} alt={user.name} />;
}
