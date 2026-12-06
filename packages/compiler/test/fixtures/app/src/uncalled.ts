import type { Todo, User } from './graphql';

// Fields with arguments read without calling them. `note` has only optional
// arguments, so calling it is a certain fix (it can be null, so it is no plain
// property, as `comments` is); `avatar` needs a size.
export function noteLength(todo: Todo) {
  return todo.note.length;
}

export function avatarOf(user: User) {
  return user.avatar;
}
