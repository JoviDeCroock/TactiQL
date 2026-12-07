import { startPages } from './graphql';

export const PAGE = 24;

/**
 * Every Pokémon whose name contains `search`, of one type or any (`type` is ''), a page at
 * a time. The `where` input object is built from the arguments; Hasura reads `{}` as "no
 * condition", so an empty type filter is `{}`, not `null`. `keepPrevious`: the grid stays
 * on screen while the next search or type loads.
 */
export function usePokedex(search: string, type: string) {
  // Named, they are the query's variables: `$pattern`, `$ofType`.
  const pattern = `%${search}%`;
  const ofType = type ? { type: { name: { _eq: type } } } : {};
  return startPages(
    // One more than shown: a next page exists only when the extra one came back.
    (query, offset = 0) =>
      query.pokemon({
        limit: PAGE + 1,
        offset,
        order_by: [{ id: 'asc' }],
        where: {
          is_default: { _eq: true },
          name: { _ilike: pattern },
          pokemontypes: ofType,
        },
      }),
    (page, offset) => (page.length > PAGE ? offset + PAGE : null),
    { keepPrevious: true },
  );
}
