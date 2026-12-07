# Pokédex

A searchable, filterable Pokédex against [PokéAPI's GraphQL API](https://graphql.pokeapi.co/v1beta2)
(no key), a [Hasura](https://hasura.io) schema generated from a Postgres database: list fields
take `where`, `order_by`, `limit` and `offset`, every relation is a field with arguments, and
every table has an aggregate. A grid that loads as you scroll, search by name, filter by type,
a details panel with stats, abilities and the evolution chain, and a team of six.

```sh
pnpm install
pnpm --filter nogql-example-pokedex dev      # http://localhost:5173
pnpm --filter nogql-example-pokedex check    # nogql check
```

PokéAPI's older `beta.pokeapi.co/graphql/v1beta` endpoint no longer answers; this uses its
successor, `graphql.pokeapi.co/v1beta2`, whose tables lost the `pokemon_v2_` prefix.

## What it shows

- **`startPages()` with offsets, in a hook, with a `where` input object built from its
  arguments.** [`usePokedex`](src/usePokedex.ts#L10-L26) asks for one more than it shows, so a
  next page exists only when the extra one came back. Hasura reads `{}` as "no condition", so
  "any type" is `pokemontypes: {}`; the whole conditional becomes one variable.
- **Fragment components spread on every item.** [`PokemonCard`](src/PokemonCard.tsx) reads the
  sprite (a `jsonb` column, read at a path: `sprites({ path: 'front_default' })`) and the types,
  each through [`TypeBadge`](src/TypeBadge.tsx)'s fragment. [`PokemonGrid`](src/PokemonGrid.tsx)
  hands every card the callbacks that open it and put it in the team.
- **Queries that take an id.** [`PokemonDetails`](src/PokemonDetails.tsx) fetches one Pokémon
  when it is opened, so the grid does not fetch stats and evolutions for every card;
  [`EvolutionChain`](src/EvolutionChain.tsx) and [`StatBar`](src/StatBar.tsx) own their
  fragments. [`Team`](src/Team.tsx) keeps the team as ids in state and fetches them with `_in`,
  whatever the grid shows.
- **Aggregates over a relation.** [`TypeFilter`](src/TypeFilter.tsx) shows how many Pokémon have
  each type: `type.pokemontypes_aggregate({ where }).aggregate?.count`.
- **Arguments from state, without flicker.** The feed is started with `keepPrevious`
  ([usePokedex.ts](src/usePokedex.ts)): the grid stays until the next search or type is in. The
  team goes through `useDeferredValue` ([App.tsx](src/App.tsx#L14-L15)). The search applies on
  submit, one request per search.

In a Hasura schema every relation takes arguments, all optional: a non-null one reads as a plain
property (`pokemon.pokemonstats`, `aggregate.count`), or is called with them
(`pokemon.pokemonsprites({ limit: 1 })`). The search pattern and the type filter are named consts
in [`usePokedex`](src/usePokedex.ts), so they are the variables `$pattern` and `$ofType`, and
`PAGE + 1` is folded into the document as `25`.

## The generated query

`pnpm exec nogql print src/usePokedex.ts`, for the grid (one request per page of 24):

```graphql
query usePokedexPagesQuery($offset: Int, $pattern: String, $ofType: pokemontype_bool_exp) {
  pokemon_81d0c572: pokemon(limit: 25, offset: $offset, order_by: [{id: asc}], where: {is_default: {_eq: true}, name: {_ilike: $pattern}, pokemontypes: $ofType}) {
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
    id
    sprites_ebb04606: sprites(path: "front_default")
  }
  pokemontypes_af21fb99: pokemontypes(order_by: [{slot: asc}]) {
    __typename
    id
    slot
    type {
      __typename
      id
      ...TypeBadge_type
    }
  }
}

fragment TypeBadge_type on type {
  __typename
  id
  name
}
```

## Files

- `schema.graphql`: fetched by introspection without descriptions (Hasura's are the same
  sentence on every list field): 938 KB, 35,000 lines. `pnpm fetch-schema` refreshes it, then
  `pnpm codegen` (about 0.3 s); `src/graphql.ts` is 1.5 MB.
- `nogql.config.ts`: Hasura's Postgres scalars (`smallint`, `float8`, `jsonb`) as TypeScript types.
- `src/Root.tsx`: the urql client (`fetchExchange` to the public endpoint) and a `QueryBoundary`
  with Retry, for when the API cannot be reached.
- `test/`: renders the app in happy-dom against responses recorded from the live API
  (`pnpm record` records them again), so tests never touch the network.
