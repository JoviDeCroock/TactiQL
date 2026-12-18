import type { RowComponentProps } from 'window-rows';
import type { Todo } from '../graphql';

export function RemoteRow({ index, todos }: RowComponentProps<{ todos: readonly Todo[] }>) {
  return <i>{todos[index]?.author?.id}</i>;
}
