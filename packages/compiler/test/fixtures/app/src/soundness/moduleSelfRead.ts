import type { User } from '../graphql';
import defaults from './moduleSelf';

export function sizeOf(user: User) {
  return user.avatar({ size: defaults.size });
}
