import { Later, startQuery, type Todo } from '../graphql';

function Title({ todo }: { todo: Todo }) {
  return <h2>{todo.text}</h2>;
}

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 3 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

// What `pending` renders comes with the first part: it shows while the part is on its way.
export function Pending() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Later pending={<Title todo={todo} />}><Comments todo={todo} /></Later>;
}

// fallback renders when the part failed: what it reads comes with the first part too.
export function Fallback() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Later pending="waiting" fallback={() => <Title todo={todo} />}><Comments todo={todo} /></Later>;
}

// The inner <Later>'s pending is inside the outer one: it comes with the outer part.
export function Nested() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Later pending="outer"><Later pending={<Title todo={todo} />}><Comments todo={todo} /></Later></Later>;
}
