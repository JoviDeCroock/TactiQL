import { Later, startQuery, type Todo } from '../graphql';

// <Later>: one response in parts. The parent renders with the first part, <Later>'s children when their part came.
function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 2 }).map((comment) => <li>{comment.body}</li>)}</ul>;
}

function Details({ todo }: { todo: Todo }) {
  return <p>{todo.text} {todo.done ? 'done' : 'open'}</p>;
}

/** text is read outside <Later> too: it comes with the first part, done with the part. */
export function ReadOutside({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.text}</h1><Later pending="…"><Details todo={todo} /></Later></article>;
}

/** Two sites, each its own part. */
export function TwoSites({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.text}</h1><Later pending="…"><Details todo={todo} /><Comments todo={todo} /></Later></article>;
}

/** A row with <Later>: one part per row. */
function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text}<Later pending="…"><Comments todo={todo} /></Later></li>;
}
export function InRows() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo) => <Row todo={todo} />)}</ul>;
}

/** Under a condition: @include, then @defer, on the same spread. */
export function UnderCondition({ id, open }: { id: string; open: boolean }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.text}</h1>{open && <Later pending="…"><Comments todo={todo} /></Later>}</article>;
}

function Avatar({ todo }: { todo: Todo }) {
  return <img src={todo.author.avatar({ size: 2 })} />;
}

/** The first part has the author (its name); the part brings its avatar: the author alone does not say the part came. */
export function Overlapping({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.author.name}</h1><Later pending="…"><Avatar todo={todo} /></Later></article>;
}
