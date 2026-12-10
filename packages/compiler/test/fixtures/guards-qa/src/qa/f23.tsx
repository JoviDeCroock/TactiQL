import { startQuery, type Todo } from '../graphql';

function Details({ todo }: { todo: Todo }) { return <>{todo.text}</>; }

export function App({ open }: { open: boolean }) {
  const q = startQuery();
  const todo = q.todo;
  return open && todo.done && <Details todo={todo} />;
}
