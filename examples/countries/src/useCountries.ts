import { startQuery } from './graphql';

/**
 * A hook that owns a query. `filter` is an input object built from the arguments; the
 * fields its callers read are merged into this query.
 */
export function useCountries(continent: string, namePattern: string) {
  return startQuery().countries({ filter: { continent: { eq: continent }, name: { regex: namePattern } } });
}
