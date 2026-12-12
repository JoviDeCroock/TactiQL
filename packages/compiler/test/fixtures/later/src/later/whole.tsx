import { Later, startMutation, startSubscription, type Todo } from '../graphql';

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 20 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

/** The latest event of a subscription comes whole: no part of it can show earlier (TACTIQL1346). */
export function Changed() {
  const latest = startSubscription().todoChanged();
  return latest ? <Later pending={<p>…</p>}><Comments todo={latest} /></Later> : null;
}

/** A mutation's result is awaited whole (TACTIQL1346). */
export async function Toggled({ id }: { id: string }) {
  const todo = await startMutation().toggleTodo({ id });
  return <Later pending={<p>…</p>}><Comments todo={todo} /></Later>;
}
