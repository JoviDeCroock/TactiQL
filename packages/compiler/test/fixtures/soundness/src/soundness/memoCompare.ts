import type { Todo } from '../graphql';

type Props = { todo: Todo; flag: boolean };

export function byAuthor(before: Props, after: Props) {
  return before.todo.author?.name === after.todo.author?.name;
}

export function byIdentity(before: Props, after: Props) {
  return before.todo === after.todo && before.flag === after.flag;
}
