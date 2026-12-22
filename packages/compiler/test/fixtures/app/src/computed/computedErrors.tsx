import { startQuery, type User } from '../graphql';

function Doubled({ user, n }: { user: User; n: number }) {
  return <i>{user.avatar({ size: n * 2 })}</i>;
}
// Not computed from props alone: a call, a prop whose default is not a literal.
function Called({ user, n }: { user: User; n: number }) {
  return <i>{user.avatar({ size: atLeastTwo(n) })}</i>;
}
function Defaulted({ user, n = Date.now() }: { user: User; n?: number }) {
  return <i>{user.avatar({ size: n * 2 })}</i>;
}

// One fragment spread twice on one object with different values, the second by a call,
// which cannot be passed keys of its own (TACTIQL2005).
export function Twice({ a, b }: { a: number; b: number }) {
  const viewer = startQuery().viewer;
  return viewer && <div><Doubled user={viewer} n={a} />{Doubled({ user: viewer, n: b })}</div>;
}

// Changed after the query starts: the value read is not the one sent.
export function Stale() {
  let count = 1;
  const viewer = startQuery().viewer;
  count = 2;
  return viewer && <Doubled user={viewer} n={count} />;
}

export function Shapes({ k }: { k: number }) {
  const viewer = startQuery().viewer;
  return viewer && <div><Called user={viewer} n={k} /><Defaulted user={viewer} /></div>;
}

function atLeastTwo(n: number) {
  return n < 2 ? 2 : n;
}
