import type { Location } from './graphql';

/** A link to a location; the API has no id for an unknown origin. */
export function LocationLink({ location }: { location: Location | null }) {
  if (!location?.id) return <>{location?.name ?? 'unknown'}</>;
  return <a href={`#/location/${location.id}`}>{location.name}</a>;
}
