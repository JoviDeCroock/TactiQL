# Rick and Morty

A Preact app with [signals](https://preactjs.com/guide/v10/signals/) against the public
[Rick and Morty API](https://rickandmortyapi.com/graphql) (no key): every character, page by
page, filtered by name, status and species; a page per character, episode and location, linked
to each other. Read it after [pokedex](../pokedex/README.md): the feed is the same idea, and
the character page is a query held in signals instead of a hook.

## Read these first

1. [`src/queries.ts`](src/queries.ts#L13-L26): a feed by page number, defined once with
   `definePages()`. The API's `info.next` is the next page's number, `null` on the last page,
   which ends the feed. [`api.live(characterList, characterFilter)`](src/queries.ts#L26) holds its
   pages as signals; `keepPrevious` keeps the list while a new filter loads.
2. [`src/CharacterList.tsx`](src/CharacterList.tsx#L9-L46) reads `characters.pages`, `.hasMore`,
   `.loading` and `.error`; reaching the end of the list loads the next page, as More does, and a
   failed page shows Retry. The filters are signals ([`state.ts`](src/state.ts#L16-L20)) the
   inputs in [`Characters.tsx`](src/Characters.tsx#L7-L24) set; `characterFilter`, one
   `FilterCharacter` computed from them, is the `$filter` variable, and a new filter starts the
   list over.
3. **Queries as signals:** [`src/queries.ts`](src/queries.ts#L28-L47). `defineQuery()` names one
   character by id; [`api.live(characterDetails, characterId)`](src/queries.ts#L42) holds it as
   signals (`signals: true` in [the config](tactiql.config.ts#L9)), its argument a signal that
   follows the route, and it runs only while a component reads it.
   [`CharacterPage`](src/CharacterPage.tsx#L7-L16) reads `.loading`, `.error` and hands
   `.data` to [`CharacterDetails`](src/CharacterDetails.tsx#L10-L27), which takes the signal of
   the data: what it reads is in the definition's operation. Hovering a card
   [preloads](src/CharacterCard.tsx#L8) the character ([`preloadCharacter`](src/queries.ts#L45-L47)),
   so its page opens from the cache.

The feed's query, from what the list and the card read of its pages:

<!-- $ tactiql print queries_characterListPagesQuery -->
```graphql
# queries_characterListPagesQuery (query) in src/queries.ts
# id: 7279ff899036225685d1c8d5408d6d3b008f48240e4e46f3af6555093b9a45bf
# $page: Int = $tactiql_param
# $filter: FilterCharacter = filter
# typenames: Character, Characters, Info
# includes CharacterCard_character from src/CharacterCard.tsx (CharacterCard)
# merges CharacterList_characters from src/CharacterList.tsx (CharacterList, what it reads from characters, a live query of the definition characterList) into queries_characterListPagesQuery
query queries_characterListPagesQuery($page: Int, $filter: FilterCharacter) {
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
# why each field: pnpm exec tactiql print queries_characterListPagesQuery --json --fields
```

`CharacterDetails` reads a signal it was given as a prop, two modules from the definition;
`tactiql why` follows it to the live query's operation:

<!-- $ tactiql why src/CharacterDetails.tsx:15 -->
```text
src/CharacterDetails.tsx:15:20: current.name
  selects Character.name in fragment CharacterDetails_character (src/CharacterDetails.tsx) at name
  in query queries_characterDetailsQuery via CharacterPage_character → CharacterDetails_character: data.character_ddac779b.name
```

Then [`EpisodePage`](src/EpisodePage.tsx) and [`LocationPage`](src/LocationPage.tsx), a query
each from the id in the URL, and the fragment components they share with the list
([`CharacterCard`](src/CharacterCard.tsx), [`LocationLink`](src/LocationLink.tsx), which takes
`Location | null`). The schema makes almost everything nullable (`results: [Character]`), so
lists are filtered with `character && <CharacterCard … />`.

## Run it, and its tests

```sh
pnpm install
pnpm --filter tactiql-example-rick-and-morty dev      # http://localhost:5173
pnpm --filter tactiql-example-rick-and-morty check    # tactiql check
pnpm --filter tactiql-example-rick-and-morty test     # the app on the fixture client
```

- [`test/App.test.tsx`](test/App.test.tsx): the app on `mockClient()`, no network. The app's
  client is a signal ([`src/client.ts`](src/client.ts)) that queries.ts connects to
  (`connect(client)`) and Root provides, so the test sets it, `client.value = mockClient(fixture)`,
  and the list, the live query and the preload all run on it. The fixture ([`test/fixture.ts`](test/fixture.ts)) began as
  `tactiql print --fixture App`; `requestLog(client.value)` says that reaching the end of the list asks for page 2, the status
  signal starts the list over, and a hover preloads the character whose page then asks for
  nothing. `mockLive(character, mock<Character>(…))` puts data in the live query directly.
- [`test/e2e.test.ts`](test/e2e.test.ts): the app built by the Vite plugin, in happy-dom,
  against responses recorded from the live API (`pnpm record` records them again).

The API limits requests per IP by their cost (a location with its hundred residents costs 8 of
a budget of 30, refilled over time). Over the limit it answers 429 without CORS headers, which
the browser reports as "Failed to fetch": [`Root`](src/Root.tsx)'s `QueryBoundary` shows it,
and Retry works once the budget has refilled.
