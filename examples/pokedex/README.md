# Pokédex

A Pokédex against [PokéAPI's GraphQL API](https://graphql.pokeapi.co/v1beta2) (no key): a grid
that loads as you scroll, search by name, filter by type, a details panel with stats, abilities
and the evolution chain, and a team of six. The schema is [Hasura](https://hasura.io)'s, generated
from Postgres: every list takes `where`, `order_by`, `limit` and `offset`, every relation is a
field with arguments, every table has an aggregate. Read it after
[countries](../countries/README.md): this one has a feed, client state and a second cache.

## Read these first

1. [`src/usePokedex.ts`](src/usePokedex.ts#L11-L31): a feed by offset (`startPages()`). It asks
   for one more than it shows, so a next page exists only when the extra one came back; the
   `where` input object is built from the arguments, and Hasura reads `{}` as "any type", so the
   whole conditional is one variable, `$ofType`.
2. [`src/PokemonCard.tsx`](src/PokemonCard.tsx#L12-L25): the fragment every item of the grid
   spreads. The sprite is a `jsonb` column read at a path (`sprites({ path: 'front_default' })`);
   each type is read through [`TypeBadge`](src/TypeBadge.tsx)'s fragment.
3. The team: **keep ids in state, find the objects in the data.**
   [`App.tsx`](src/App.tsx#L13-L18) keeps the team as `number[]`, never as Pokémon objects
   (state is not traced, so an object kept there would carry only what its first query read).
   The grid finds membership in its own data, [`team.includes(each.id)`](src/PokemonGrid.tsx#L29),
   and [`Team`](src/Team.tsx#L5-L6) finds the members with a query of its own (`_in: ids`),
   whatever the grid shows now. `useDeferredValue` keeps the old team on screen while the new
   one loads.

The grid's query, written from the hook, the grid and the card:

<!-- $ tactiql print src/usePokedex.ts -->
```graphql
# usePokedexPagesQuery (query) in src/usePokedex.ts
# id: ad077948dc00fb0b59d52d9f75b961f9ba98bf73cf7b5e275b143fd2920d4076
# $offset: Int = $tactiql_param
# $pattern: String = pattern
# $ofType: pokemontype_bool_exp = ofType
# typenames: pokemon, pokemonsprites, pokemontype, type
# includes PokemonCard_pokemon from src/PokemonCard.tsx (PokemonCard)
# merges PokemonGrid_usePokedex_pages from src/PokemonGrid.tsx (PokemonGrid, what it reads from usePokedex()) into usePokedexPagesQuery
# includes TypeBadge_type from src/TypeBadge.tsx (TypeBadge)
query usePokedexPagesQuery($offset: Int, $pattern: String, $ofType: pokemontype_bool_exp) {
  pokemon_81d0c572: pokemon(
    limit: 25
    offset: $offset
    order_by: [{id: asc}]
    where: {is_default: {_eq: true}, name: {_ilike: $pattern}, pokemontypes: $ofType}
  ) {
    __typename
    id
    ...PokemonCard_pokemon
  }
}

fragment PokemonCard_pokemon on pokemon {
  __typename
  id
  name
  pokemonsprites_e398fa63: pokemonsprites(limit: 1) {
    __typename
    id  # key
    sprites_ebb04606: sprites(path: "front_default")
  }
  pokemontypes_af21fb99: pokemontypes(order_by: [{slot: asc}]) {
    __typename
    id  # key
    slot
    type {
      __typename
      id  # key
      ...TypeBadge_type
    }
  }
}

fragment TypeBadge_type on type {
  __typename
  id  # key
  name
}
# why each field: pnpm exec tactiql print usePokedexPagesQuery --json --fields
```

The id a card hands to "Add to team" is read in a click handler; the card is in two queries, so
it is selected in both:

<!-- $ tactiql why src/PokemonCard.tsx:23 -->
```text
src/PokemonCard.tsx:23:51: pokemon.id
  selects pokemon.id in fragment PokemonCard_pokemon (src/PokemonCard.tsx) at id
  in query TeamQuery via PokemonCard_pokemon: data.pokemon_384ca531.id
    unbounded pokemon
  in query usePokedexPagesQuery via PokemonGrid_usePokedex_pages → PokemonCard_pokemon: data.pokemon_81d0c572.id
    up to 25 pokemon
```

Then [`PokemonDetails`](src/PokemonDetails.tsx) (a query by id, started when a card is opened,
so the grid does not fetch stats for every card) and [`TypeFilter`](src/TypeFilter.tsx) (an
aggregate over a relation: `type.pokemontypes_aggregate({ where }).aggregate?.count`).

## Two caches

[`src/client.ts`](src/client.ts#L12-L15) sets up urql's document cache, or, with
`?cache=graphcache` in the address, Graphcache with the options tactiql generates from the schema
([`src/graphql.cache.ts`](src/graphql.cache.ts), written by `tactiql codegen` because the package
depends on `@urql/exchange-graphcache`: the key of each type, `() => null` for the aggregates),
through `normalizedCache()` from `@tactiql/runtime/graphcache`.
Both send the same requests here, and both tests run on both.

This app needs only the document cache: it never changes data, and every screen is a query of
its own. Choose Graphcache when mutations change objects that several queries show (a team
stored on the server, say, edited from the grid and the team at once): it stores each Pokémon
once by its key, so a mutation's result updates every query that shows it without asking
again, where the document cache asks again for every query with a type the mutation returns.

## Run it, and its tests

```sh
pnpm install
pnpm --filter tactiql-example-pokedex dev      # http://localhost:5173 (?cache=graphcache)
pnpm --filter tactiql-example-pokedex check    # tactiql check
pnpm --filter tactiql-example-pokedex test     # the screen on the fixture client
```

- [`test/App.test.tsx`](test/App.test.tsx): the screen on `mockClient()`, on each cache. The
  fixture began as `tactiql print --fixture App`, trimmed by hand, with `pokemon` as a function of
  its arguments; `requestLog(client)` says that the end of the grid asks for one page from offset
  24, that a type starts the feed over (`ofType` changed), and that the team is asked for once.
- [`test/e2e.test.ts`](test/e2e.test.ts): the app built by the Vite plugin, in happy-dom,
  against responses recorded from the live API (`pnpm record` records them again): offline
  first, Retry, two pages, a search, a type, a Pokémon's details, a team.

`schema.graphql` was fetched by introspection without descriptions (938 KB; `pnpm fetch-schema`
refreshes it, then `pnpm codegen`). [`tactiql.config.ts`](tactiql.config.ts) maps Hasura's Postgres
scalars (`smallint`, `float8`, `jsonb`) to TypeScript types. PokéAPI's older
`beta.pokeapi.co/graphql/v1beta` no longer answers; `graphql.pokeapi.co/v1beta2` is its
successor, whose tables lost the `pokemon_v2_` prefix.
