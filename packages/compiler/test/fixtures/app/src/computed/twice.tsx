import { startQuery, type User } from '../graphql';

// One child spread twice on one object reads its field under one key, which holds one
// value: the spreads must pass the same arguments, computed or not (NOGQL2005), and may
// pass different ones on different objects.
function Doubled({ user, n }: { user: User; n: number }) {
  return <i>{user.avatar({ size: n * 2 })}</i>;
}
function Plain({ user, n }: { user: User; n: number }) {
  return <i>{user.avatar({ size: n })}</i>;
}

export function PlainLiterals() {
  const viewer = startQuery().viewer;
  return viewer && <><Plain user={viewer} n={2} /><Plain user={viewer} n={3} /></>;
}
export function PlainProps({ a, b }: { a: number; b: number }) {
  const viewer = startQuery().viewer;
  return viewer && <><Plain user={viewer} n={a} /><Plain user={viewer} n={b} /></>;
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
  return todo?.author && <><Doubled user={todo.author} n={a} /><Plain user={todo.author} n={a} /></>;
}
