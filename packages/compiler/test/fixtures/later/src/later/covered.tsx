import { Later, startQuery, type Todo } from '../graphql';

function Title({ todo }: { todo: Todo }) {
  return <h2>{todo.text}</h2>;
}

/** Everything the part reads is read outside too: it comes with the first part. */
export function Covered({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <div><h1>{todo.text}</h1><Later pending={<p>…</p>}><Title todo={todo} /></Later></div>;
}
