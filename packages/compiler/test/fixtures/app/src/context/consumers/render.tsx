import type { User } from '../../graphql';

// A render function in another module, also called directly with data of its own.
export function renderAuthor(user: User | null) {
  return <i>{user?.avatar({ size: 4 })}</i>;
}
