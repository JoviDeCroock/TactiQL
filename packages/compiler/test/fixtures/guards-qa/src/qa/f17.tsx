import { startQuery, type Todo } from '../graphql';

function Details({ todo }: { todo: Todo }) { return <>{todo.text}</>; }

export function App() {
  const q = startQuery();
  const todo = q.todo;
  const open = todo.done;
  return open && <Details todo={todo} />;
}
