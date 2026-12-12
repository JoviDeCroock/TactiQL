import { Later, startQuery, type Todo } from '../graphql';
import { Later as Deferred } from '../graphql';

function Title({ todo }: { todo: Todo }) {
  return <p>{todo.text}</p>;
}

function Done({ todo }: { todo: Todo }) {
  return <p>{String(todo.done)}</p>;
}

function Key({ todo }: { todo: Todo }) {
  return <p>{todo.id}</p>;
}

function Header({ todo }: { todo: Todo }) {
  return <h1>{todo.text}</h1>;
}

// Title is read outside too: its spread comes with the first part, Done's is the part. The <Later> defers Done: no TACTIQL1345 (QA12 #6).
export function AlreadyRead() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <><Title todo={todo} /><Later><Title todo={todo} /><Done todo={todo} /></Later></>;
}

// Key reads only id, which the first part always has: no part, and TACTIQL1345 says it is a key field (QA12 #7).
export function OnlyKey() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Later><Key todo={todo} /></Later>;
}

// Header reads all Title reads: no part, and TACTIQL1345 names Header's fragment.
export function ReadByHeader() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <><Header todo={todo} /><Later><Title todo={todo} /></Later></>;
}

// A <Later> inside a <Later>, and <Later> imported under another name: a part each.
export function Nested() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Later><Title todo={todo} /><Later><Done todo={todo} /></Later></Later>;
}

export function Aliased() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Deferred><Title todo={todo} /></Deferred>;
}
