import { Later, startQuery, type Todo } from '../graphql';

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 20 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

function Done({ todo }: { todo: Todo }) {
  return <p>{todo.done ? 'done' : 'open'}</p>;
}

const readers = [Comments, Done];

/** The tag inside <Later> is a parameter: each component it may be is a part (AN's finding). */
export function EachReader({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.text}</h1>{readers.map((Read) => <Later key={Read.name} pending="…"><Read todo={todo} /></Later>)}</article>;
}

/** The same tag without <Later>. */
export function EachPlain({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.text}</h1>{readers.map((Read) => <Read key={Read.name} todo={todo} />)}</article>;
}

/** A tag that is either of two components, chosen by a prop. */
export function EitherTag({ id, open }: { id: string; open: boolean }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  const Read = open ? Comments : Done;
  return <article><h1>{todo.text}</h1><Later pending="…"><Read todo={todo} /></Later></article>;
}

const byKind = { comments: Comments, done: Done };

/** A tag picked from an object of the project written out. */
export function PickedTag({ id, kind }: { id: string; kind: 'comments' | 'done' }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  const Read = byKind[kind];
  return <article><h1>{todo.text}</h1><Later pending="…"><Read todo={todo} /></Later></article>;
}
