# Countries

The smallest tactiql example, against the public
[Countries API](https://countries.trevorblades.com/graphql) (no key): pick a continent, search
its countries by name, click one for its details. One screen, one hook, one test of each kind.

## Read these first

1. [`src/useCountries.ts`](src/useCountries.ts#L1-L10): a hook that owns a query. It builds the
   `filter` input object from its arguments, and `keepPrevious` keeps the list on screen while
   the next one loads. It reads no field itself.
2. [`src/App.tsx`](src/App.tsx#L23-L27): `Countries` calls the hook and reads `code`; what it
   reads, and what the rows it renders read, is merged into the hook's query.
3. [`src/CountryRow.tsx`](src/CountryRow.tsx#L4-L12): a fragment component. It takes a
   `Country` and reads `code`, `emoji` and `name`; the list's query spreads its fragment.

That is the query the compiler wrote from those three files:

<!-- $ tactiql print src/useCountries.ts -->
```graphql
# useCountriesQuery (query) in src/useCountries.ts
# id: f045ae5dbad5908a2d2f157d73c0b0af78dc66b7738d371306cc83893f5cec7e
# $continent: String = continent
# $namePattern: String = namePattern
# typenames: Country
# merges App_Countries_useCountries from src/App.tsx (Countries, what it reads from useCountries()) into useCountriesQuery
# includes CountryRow_country from src/CountryRow.tsx (CountryRow)
query useCountriesQuery($continent: String, $namePattern: String) {
  countries_65fe0597: countries(
    filter: {continent: {eq: $continent}, name: {regex: $namePattern}}
  ) {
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
# why each field: tactiql print useCountriesQuery --json --fields
```

`code` is read in a click handler, two components away from the hook; `tactiql why` follows it:

<!-- $ tactiql why src/CountryRow.tsx:7 -->
```text
src/CountryRow.tsx:7:47: country.code
  selects Country.code in fragment CountryRow_country (src/CountryRow.tsx) at code
  in query useCountriesQuery via App_Countries_useCountries → CountryRow_country: data.countries_65fe0597.code
```

Then [`src/CountryDetails.tsx`](src/CountryDetails.tsx): a second query by `code`, so the list
does not fetch details for every row. The pane is on screen before a row is clicked, and its
query is [not sent](src/CountryDetails.tsx#L9-L11) until then: its only root field is under
`code ? ... : null` (`# not sent when !code` in `tactiql print`), so nothing suspends and it says
"Pick a country."; picking one is the query's first load ([`test/App.test.tsx`](test/App.test.tsx)).

## Run it, and its tests

```sh
pnpm install
pnpm --filter tactiql-example-countries dev        # http://localhost:5173
pnpm --filter tactiql-example-countries check      # tactiql check
pnpm --filter tactiql-example-countries test       # the screen on the fixture client
```

- [`test/App.test.tsx`](test/App.test.tsx): the screen on `mockClient()`, no network. The
  fixture began as `tactiql print --fixture App` and was trimmed by hand; `requestLog(client)`
  says that choosing a continent asks for the list again, naming `continent` as what changed.
- [`test/e2e.test.ts`](test/e2e.test.ts): the app built by the Vite plugin, in happy-dom,
  against responses recorded from the live API ([`test/recordings.json`](test/recordings.json);
  `pnpm record` records them again): offline first, Retry, a search, a country, another
  continent.
