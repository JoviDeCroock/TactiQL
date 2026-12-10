import { Later, type Todo } from '../graphql';

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 5 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

/** The same function and component names as in the other rows module: the labels stay apart. */
export function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text}<Later pending={<p>…</p>}><Comments todo={todo} /></Later></li>;
}
