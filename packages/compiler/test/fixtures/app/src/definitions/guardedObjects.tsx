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

/** A flag first (`arg.on && viewer && { ... }`): the flag or a missing viewer, or the object. */
export const withFlagFirst = defineQuery((query, arg: { size: number; on: boolean }) => {
  const viewer = query.viewer;
  return arg.on && viewer && { viewer, avatar: viewer.avatar({ size: arg.size }) };
});

export const withFlagTernary = defineQuery((query, arg: { size: number; on: boolean }) => {
  const viewer = query.viewer;
  return arg.on && viewer ? { viewer, avatar: viewer.avatar({ size: arg.size }) } : null;
});

const SETTINGS = { detailed: true };

export const withModuleFlag = defineQuery((query, size: number) => {
  const viewer = query.viewer;
  return SETTINGS.detailed && viewer && { viewer, avatar: viewer.avatar({ size }) };
});

export function Profile() {
  const one = startQuery(withAnd, 64);
  const two = startQuery(withTernary, 32);
  const three = startQuery(withFlagFirst, { size: 16, on: true });
  const four = startQuery(withFlagTernary, { size: 16, on: true });
  const five = startQuery(withModuleFlag, 8);
  return [one?.avatar, one?.viewer.name, two?.avatar, two?.viewer.name, three ? three.avatar : 'off', three && three.viewer.name,
    four ? four.avatar : 'off', four && four.viewer.name, five ? five.avatar : 'off', five && five.viewer.name];
}
