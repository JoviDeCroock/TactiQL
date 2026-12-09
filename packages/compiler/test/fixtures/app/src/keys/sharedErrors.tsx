import { defineQuery, startQuery } from '../graphql';
import { Face } from './Faces';

// A definition read by two components, each with a size of its own: one query fetches the
// data of both, and keys of its own are given only between the sites of one component.
export const profile = defineQuery((query) => query.viewer);

export function Small() {
  const viewer = startQuery(profile);
  return viewer && <Face user={viewer} size={12} />;
}

export function Large() {
  const viewer = startQuery(profile);
  return viewer && <Face user={viewer} size={120} />;
}

export function Both() {
  return <div><Small /><Large /></div>;
}
