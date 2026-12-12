import { startQuery, type User } from '../graphql';

// TACTIQL1175: nothing is read, nothing is handed on.
export function Empty() {
  startQuery();
  return <p>Hello</p>;
}
export function Unused() {
  const query = startQuery();
  return <p>{typeof query}</p>;
}

// Handed to a component that is followed: fine, whatever it reads.
function Header({ viewer }: { viewer: User | null }) {
  return <h1>{viewer ? 'signed in' : 'guest'}</h1>;
}
export function Handed() {
  const viewer = startQuery().viewer;
  return <Header viewer={viewer} />;
}
