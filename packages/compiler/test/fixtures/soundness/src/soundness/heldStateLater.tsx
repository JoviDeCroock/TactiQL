import { useState } from 'react';
import { Later, startQuery, type Comment, type Todo } from '../graphql';

// A read through state is fetched whenever its component renders: never in a <Later> part, never
// behind an @include, whatever the data it is set from is read for elsewhere.

function Details({ todo }: { todo: Todo }) {
  return <p>{todo.done ? 'done' : 'open'} {todo.author?.name} {todo.note()}</p>;
}

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 2 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

// Set from the object a <Later> part reads: what is read through the state comes with the first part.
export function FromPartObject({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  const [selected, setSelected] = useState<Todo | null>(null);
  if (!todo) return null;
  return (
    <article>
      <h1 onClick={() => setSelected(todo)}>{todo.text}</h1>
      <Later pending="…"><Details todo={todo} /></Later>
      {selected && <p>{selected.done ? 'done' : 'open'} {selected.author?.name}</p>}
    </article>
  );
}

// Set from a list only a <Later> part reads otherwise.
export function FromPartList({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  const [shown, setShown] = useState<Comment | null>(null);
  if (!todo) return null;
  return (
    <article>
      <Later pending="…"><Comments todo={todo} /></Later>
      <button onClick={() => setShown(todo.comments({ first: 2 })[0] ?? null)}>first</button>
      {shown && <q>{shown.body}</q>}
    </article>
  );
}

// Set under one condition, read under another: neither is the read's condition.
export function UnderConditions({ id, open, show }: { id: string; open: boolean; show: boolean }) {
  const todo = startQuery().todo({ id });
  const [selected, setSelected] = useState<Todo | null>(() => (open ? todo : null));
  if (!todo) return null;
  return (
    <article>
      {open && <button onClick={() => setSelected(todo)}>{todo.text}</button>}
      {show && selected?.author ? <b>{selected.author.name}</b> : null}
      {show && <i>{todo.done ? 'done' : 'open'}</i>}
    </article>
  );
}

// State inside a <Later> part's own component: its reads are that component's, in its part.
function Picked({ todo }: { todo: Todo }) {
  const [picked, setPicked] = useState<Comment | null>(null);
  return (
    <ul>
      {todo.comments({ first: 3 }).map((comment) => <li key={comment.id} onClick={() => setPicked(comment)}>{comment.id}</li>)}
      {picked && <q>{picked.author.name}</q>}
    </ul>
  );
}

export function InsidePart({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.text}</h1><Later pending="…"><Picked todo={todo} /></Later></article>;
}
