import { startQuery, type Todo } from '../graphql';

function Details({ todo }: { todo: Todo }) { return <>{todo.text}</>; }

export function App() {
  const q = startQuery();
  const todo = q.todo;
  switch (todo.status) { case "new": return <Details todo={todo} />; default: return null; }
}
