import { startQuery, type Todo } from '../graphql';

function Details({ todo }: { todo: Todo }) { return <>{todo.text}</>; }
const details = (todo: Todo) => todo.text;
export function App() {
  const q = startQuery();
  const todo = q.todo;
  return (todo.done ? details : undefined)?.(todo);
}
