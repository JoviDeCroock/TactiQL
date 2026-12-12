import { startQuery, type User } from '../graphql';

// One child rendered twice on one object with different arguments, computed or not: the
// later site reads its field under a key of its own, which the compiler passes it in the
// hidden prop $tactiql. Equal values share a key; a site rendered by a call, which cannot be
// passed keys, stays TACTIQL2005 (computedErrors.tsx).
function Doubled({ user, n }: { user: User; n: number }) {
  return <i>{user.avatar({ size: n * 2 })}</i>;
}
function Sized({ user, n }: { user: User; n: number }) {
  return <i>{user.avatar({ size: n })}</i>;
}

export function PlainLiterals() {
  const viewer = startQuery().viewer;
  return viewer && <><Sized user={viewer} n={2} /><Sized user={viewer} n={3} /></>;
}
export function PlainProps({ a, b }: { a: number; b: number }) {
  const viewer = startQuery().viewer;
  return viewer && <><Sized user={viewer} n={a} /><Sized user={viewer} n={b} /></>;
}
export function ComputedLiterals() {
  const viewer = startQuery().viewer;
  return viewer && <><Doubled user={viewer} n={2} /><Doubled user={viewer} n={3} /></>;
}
export function ComputedMixed({ a }: { a: number }) {
  const viewer = startQuery().viewer;
  return viewer && <><Doubled user={viewer} n={a} /><Doubled user={viewer} n={3} /></>;
}

// The same values, different objects, different children: each compiles.
export function Same({ a }: { a: number }) {
  const viewer = startQuery().viewer;
  return viewer && <><Doubled user={viewer} n={a} /><Doubled user={viewer} n={a} /></>;
}
export function DifferentObjects() {
  const query = startQuery();
  const author = query.todos({ limit: 1 })[0]?.author;
  return <>{query.viewer && <Doubled user={query.viewer} n={2} />}{author && <Doubled user={author} n={3} />}</>;
}
export function DifferentChildren({ a }: { a: number }) {
  const todo = startQuery().todos({ limit: 1 })[0];
  return todo?.author && <><Doubled user={todo.author} n={a} /><Sized user={todo.author} n={a} /></>;
}
