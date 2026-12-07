import { signal } from '@preact/signals';
import { startQuery, type Todo } from '../graphql';

// Not exported: only a query of this module can compute it.
const theme = signal('dark');

export function Themed({ todo }: { todo: Todo }) {
  return <p>{todo.note({ locale: theme.value })}</p>;
}

export function SameModule() {
  return startQuery().todos({ limit: 1 }).map((todo) => <Themed todo={todo} />);
}
