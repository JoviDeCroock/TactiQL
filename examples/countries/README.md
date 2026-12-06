# Countries

The smallest nogql example: one screen against the public
[Countries API](https://countries.trevorblades.com/graphql) (no key). Pick a continent, search
its countries by name, click one for its details.

```sh
pnpm install
pnpm --filter nogql-example-countries dev      # http://localhost:5173
pnpm --filter nogql-example-countries check    # nogql check
```

## What it shows

- **A hook that owns a query, with an input object built from its arguments.**
  [`useCountries`](src/useCountries.ts#L7-L9) passes `filter: { continent: { eq }, name: { regex } }`;
  the values become variables. What its caller [`Countries`](src/App.tsx#L23-L27) reads is merged
  into the hook's query.
- **A fragment component.** [`CountryRow`](src/CountryRow.tsx) takes a `Country` and reads its
  emoji, name and code; the list spreads its fragment.
- **A second query that takes an id.** [`CountryDetails`](src/CountryDetails.tsx) fetches one
  country by `code` when it is clicked, so the list does not fetch details for every row. The
  selection is kept as a code in state.
- **Arguments from state, without flicker.** The continent and the search go through
  `useDeferredValue` ([App.tsx](src/App.tsx#L33-L35)): the list stays until the next one is in.
  The search is turned into the regex the API expects in the component and handed to the hook;
  a hook's parameter may be any value.

`name` takes an optional `lang` argument in this schema, so it is read as `country.name()`.

## The generated queries

`pnpm exec nogql print`, for the list (the hook's query, with the fragment of the row):

```graphql
query useCountriesQuery($eq: String, $regex: String) {
  countries_b943fd59: countries(filter: {continent: {eq: $eq}, name: {regex: $regex}}) {
    __typename
    ...CountryRow_country
  }
}

fragment CountryRow_country on Country {
  __typename
  code
  emoji
  name
}

query App_ContinentsQuery {
  continents {
    __typename
    code
    name
  }
}
```

## Files

- `schema.graphql`: fetched by introspection, `pnpm fetch-schema` refreshes it, then `pnpm codegen`.
- `src/Root.tsx`: the urql client (`fetchExchange` to the public endpoint) and an error boundary
  with Retry, for when the API cannot be reached.
- `test/`: renders the app in happy-dom against responses recorded from the live API
  (`pnpm record` records them again), so tests never touch the network.
