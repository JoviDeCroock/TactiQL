import { startQuery } from './graphql';

// Who is signed in: the root field `viewer` takes no arguments.
export function ViewerBadge() {
  const viewer = startQuery().viewer;
  return <p id="viewer">{viewer.name} {viewer.email} {viewer.role}</p>;
}
