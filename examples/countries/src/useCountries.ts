import { startQuery } from './graphql';

/**
 * A hook that owns a query. `filter` is an input object built from the arguments; the
 * fields its callers read are merged into this query. `keepPrevious`: the list stays on
 * screen while the next continent or search loads.
 */
export function useCountries(continent: string, namePattern: string) {
  return startQuery({ keepPrevious: true }).countries({ filter: { continent: { eq: continent }, name: { regex: namePattern } } });
}
