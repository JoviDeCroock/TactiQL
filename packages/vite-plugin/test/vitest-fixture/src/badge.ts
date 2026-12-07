import type { User } from './graphql';

/** The child: the tests edit what it reads. */
export function badge(user: User) {
  return `[${user.name}]`;
}
