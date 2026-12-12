import { type User } from '../graphql';

// A static of a class its module does not export, read in a fragment's field argument: a query of another module
// (moduleClassHiddenQuery.ts) computes it where it starts and cannot import it. TACTIQL1135 says to export the class.
class Sizes {
  static avatar = 40;
}
export function hiddenAvatar(user: User) {
  return user.avatar({ size: Sizes.avatar });
}
