import { Later, startQuery, type Todo } from '../graphql';

function Details({ todo }: { todo: Todo }) {
  return <section><h2>{todo.text}</h2><ul>{todo.comments({ first: 20 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul></section>;
}

/** text is read outside <Later> too: it comes with the first part. */
export function First({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.text}</h1><Later pending={<p>…</p>}><Details todo={todo} /></Later></article>;
}
