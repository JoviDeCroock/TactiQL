import type { Sample, Todo } from '../graphql';

type Props = { todo: Todo; flag: boolean };

export function byAuthor(before: Props, after: Props) {
  return before.todo.author?.name === after.todo.author?.name;
}

export function byIdentity(before: Props, after: Props) {
  return before.todo === after.todo && before.flag === after.flag;
}

export function byDone(before: Todo, after: Todo) {
  return before.done === after.done;
}

export function byY({ y }: Sample, { y: next }: Sample) {
  return y === next;
}

export function sameTodo(before: Todo, after: Todo) {
  return before === after;
}
