# Rick and Morty

A Preact app with [signals](https://preactjs.com/guide/v10/signals/) against the public
[Rick and Morty API](https://rickandmortyapi.com/graphql) (no key): every character, page by
page, filtered by name, status and species; a page per character, episode and location, linked
to each other.

```sh
pnpm install
pnpm --filter nogql-example-rick-and-morty dev      # http://localhost:5173
pnpm --filter nogql-example-rick-and-morty check    # nogql check
```

## What it shows

- **`startPages()` with page numbers.** [`CharacterList`](src/CharacterList.tsx#L5-L9) reads
  `characters({ page, filter })`; the API's `info.next` is the next page's number, or `null`
  on the last page.
- **Filters in signals, passed down as an input object.** [`Characters`](src/Characters.tsx#L8-L28)
  binds the inputs to the signals in [`state.ts`](src/state.ts#L15-L20) and passes their values
  to the list as one `FilterCharacter` prop, which becomes the `$filter` variable. When a filter
  changes, the list starts over from its first page.
- **Small components that each own a fragment.** [`CharacterCard`](src/CharacterCard.tsx) is
  rendered by the list, an episode's cast and a location's residents; each of their queries
  spreads its fragment. [`EpisodeRow`](src/EpisodeRow.tsx) and
  [`LocationLink`](src/LocationLink.tsx) (which takes `Location | null`: a character's origin may
  be unknown) do the same on the character page.
- **A query as signals.** [`queries.ts`](src/queries.ts) holds the character on screen as a
  live query, `api.live(characterDetails, characterId)` (`signals: true` in the config): its
  argument is a signal that follows the route, and it runs only while a component reads it.
  [`CharacterPage`](src/CharacterPage.tsx) reads `character.loading`, `character.error` and
  hands `character.data` to [`CharacterDetails`](src/CharacterDetails.tsx), which takes the
  signal of its data: what it reads is in the definition's operation. Hovering a
  [`CharacterCard`](src/CharacterCard.tsx) preloads the character, so the page opens from
  the cache. The test renders `CharacterDetails` with `signal(mock<Character>(...))`.
- **A query per page, from an id in the URL.** [`EpisodePage`](src/EpisodePage.tsx) and
  [`LocationPage`](src/LocationPage.tsx) each start their own query with `startQuery()`; the
  route is a signal read from `location.hash`.

The API limits requests per IP by their cost (a location with its hundred residents costs 8 of a
budget of 30, refilled over time). Over the limit it answers 429 without CORS headers, which the
browser reports as "Failed to fetch": the `QueryBoundary` shows it, and Retry works once the
budget has refilled.

The schema makes almost everything nullable (`results: [Character]`, `id: ID`), so lists are
filtered with `character && <CharacterCard … />`. The next page is `info.next`, `null` on the
last page, which ends the feed; with `keepPrevious` the list stays while a new filter loads.

## The generated query

`pnpm exec nogql print src/CharacterList.tsx`, for the list (one request per page):

```graphql
query CharacterList_feedPagesQuery($page: Int, $filter: FilterCharacter) {
  characters_3a58ea56: characters(filter: $filter, page: $page) {
    __typename
    info {
      __typename
      count
      next
    }
    results {
      __typename
      id
      ...CharacterCard_character
    }
  }
}

fragment CharacterCard_character on Character {
  __typename
  id
  image
  name
  species
  status
}
```

## Files

- `schema.graphql`: fetched by introspection, `pnpm fetch-schema` refreshes it, then `pnpm codegen`.
- `src/client.ts`: the app's urql client (`fetchExchange` to the public endpoint), which the live
  query runs on; `src/Root.tsx` provides it, with a `QueryBoundary` and Retry for when the API
  cannot be reached.
- `test/`: renders the app in happy-dom against responses recorded from the live API
  (`pnpm record` records them again), so tests never touch the network.
