import { type User } from '../graphql';

// moduleClassHidden.ts as TACTIQL1135 advises: the class exported.
export class Sizes {
  static avatar = 40;
}
export function shownAvatar(user: User) {
  return user.avatar({ size: Sizes.avatar });
}
