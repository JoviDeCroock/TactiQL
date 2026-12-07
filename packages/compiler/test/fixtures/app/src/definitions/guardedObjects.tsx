import { defineQuery, startQuery } from '../graphql';

/** `viewer && { ... }` is the object or a missing viewer, like `viewer ? { ... } : null`: never the viewer itself. */
export const withAnd = defineQuery((query, size: number) => {
  const viewer = query.viewer;
  return viewer && { viewer, avatar: viewer.avatar({ size }) };
});

export const withTernary = defineQuery((query, size: number) => {
  const viewer = query.viewer;
  return viewer ? { viewer, avatar: viewer.avatar({ size }) } : null;
});

export function Profile() {
  const one = startQuery(withAnd, 64);
  const two = startQuery(withTernary, 32);
  return [one?.avatar, one?.viewer.name, two?.avatar, two?.viewer.name];
}
