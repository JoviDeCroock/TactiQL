import type { Todo } from '../graphql';

export function Row(t: Todo) {
  return t.done;
}
