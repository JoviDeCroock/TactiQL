import type { Todo, User } from './graphql';

// Fields with arguments read without calling them. `comments` has only optional
// arguments, so calling it is a certain fix; `avatar` needs a size.
export function commentCount(todo: Todo) {
  return todo.comments.length;
}

export function avatarOf(user: User) {
  return user.avatar;
}
