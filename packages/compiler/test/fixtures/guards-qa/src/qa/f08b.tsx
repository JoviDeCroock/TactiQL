import { startQuery, type Todo } from '../graphql';

function Details({ todo }: { todo: Todo }) { return <>{todo.text}</>; }

export function App() {
  const q = startQuery();
  const todo = q.todo;
  return <>
    {todo.done && <Details todo={todo} />}
    {todo.priority > 0 && <Details todo={todo} />}
    {todo.status === 'new' && <Details todo={todo} />}
  </>;
}
