# Examples

In the order to read them; each README is a guided reading of ten minutes: the files to open
first, the query the compiler wrote from them, and a `tactiql why`.

| Example | What you learn there |
| --- | --- |
| [`examples/countries`](../../examples/countries/README.md) | The smallest: one screen, a hook that owns a query, an input-object filter built from its arguments, `keepPrevious`; one fixture-client test and one recorded test (React, the public Countries API) |
| [`examples/pokedex`](../../examples/pokedex/README.md) | A feed by offset loaded as you scroll, fragment components on every item, aggregates, ids kept in state and found in the data (the team), Graphcache as a second client setup (React, PokéAPI's Hasura schema) |
| [`examples/rick-and-morty`](../../examples/rick-and-morty/README.md) | Filters in signals, a feed definition by page number held as signals (`api.live`) and loaded at the end of the list, a query held as signals preloaded on hover, `mockLive` in a test (Preact, the Rick and Morty API) |
| [`examples/todos`](../../examples/todos/README.md) | Mutations: an optimistic insert, a delete, a typed patch of many objects and of a count no mutation returns, a conditional value; a subscription, a polling feed, data through context, a list that belongs to an object, server rendering and persisted operations (React, an in-page server) |
| [`examples/preact`](../../examples/preact/README.md) | Props that drive a fragment (fragment arguments), a payload wrapper's optimistic value, one definition for components and a plain function (Preact) |
| [`examples/next`](../../examples/next/README.md) | Server components that fetch and pass data down, `<Hydrate>`, client components reading the same query live, a server action whose result `api.accept` applies, a streamed boundary, tests of a hydrated page on the fixture client (Next.js app router) |
| [`examples/ssr`](../../examples/ssr/README.md) | Server rendering without server components: `hydrationStream()` with `renderToPipeableStream`, an api per request with the visitor's cookie, a `<Later>` part that streams after the page, a crawler's page in one flush, what an api made once for every request does; tests of the built app in happy-dom's browser that count the server's and the browser's requests (React, Vite and Node.js's `http`) |
| [`examples/session`](../../examples/session/README.md) | Sign-in and sign-out with `connect(signal)`: a client per token, a live query and components that follow it, a switch while data is on screen and a mutation on its way; one test per rule of the guide, with `requestLog` saying `client` (Preact, `signals: true`, an in-page server with two users) |
| [`examples/adopt-urql`](../../examples/adopt-urql/README.md) | An urql app with one screen moved to TactiQL: two `useQuery` screens and one TactiQL screen on the app's client, the screen before and after, a mutation from each side, on the document cache and Graphcache; TypeScript 5.9 (React, an in-page server) |
| [`examples/rest`](../../examples/rest/README.md) | A REST API and no GraphQL server: `executeExchange` runs each operation in the browser, against resolvers that call `fetch`; the fields on screen decide which endpoints are called (React, a REST API in the Vite dev server) |
| [`examples/worker`](../../examples/worker/README.md) | No components: `api.query`, `fetch`, `preload`, `watch`, a mutation and a subscription with `for await`, in a script (`@tactiql/runtime`) |

The first three run against public APIs that need no key; their tests replay recorded responses.

## Feature index

Where each feature of the guide is shown, by file:

| Feature | Example file |
| --- | --- |
| A hook that owns a query, an input object built from arguments | [countries/src/useCountries.ts](../../examples/countries/src/useCountries.ts#L1-L10) |
| Fragment components | [countries/src/CountryRow.tsx](../../examples/countries/src/CountryRow.tsx#L4-L12), [pokedex/src/PokemonCard.tsx](../../examples/pokedex/src/PokemonCard.tsx#L12-L25), [todos/src/TodoItem.tsx](../../examples/todos/src/TodoItem.tsx#L11-L31) |
| Fragment arguments (props that drive a fragment) | [preact/src/TodoList.tsx](../../examples/preact/src/TodoList.tsx#L15-L19), [preact/src/TodoItem.tsx](../../examples/preact/src/TodoItem.tsx#L3-L24) |
| Preact signals as arguments | [rick-and-morty/src/queries.ts](../../examples/rick-and-morty/src/queries.ts#L18-L26) |
| Data through context | [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L38), [todos/src/TodoItem.tsx](../../examples/todos/src/TodoItem.tsx#L13) |
| Keep ids in state, find the objects in the data ([pattern 3](queries.md#patterns)) | [pokedex/src/App.tsx](../../examples/pokedex/src/App.tsx#L13-L18), [pokedex/src/Team.tsx](../../examples/pokedex/src/Team.tsx#L5-L6) |
| A subscription, its latest event and a reducer | [todos/src/LatestTodo.tsx](../../examples/todos/src/LatestTodo.tsx#L4-L17) |
| Pending state: `useAction` | [next/src/app/todos/[id]/LiveStatus.tsx](../../examples/next/src/app/todos/[id]/LiveStatus.tsx#L13-L17) |
| Optimistic value of the object a mutation returns, between two literals | [todos/src/TodoItem.tsx](../../examples/todos/src/TodoItem.tsx#L23), [next/src/app/todos/[id]/LiveStatus.tsx](../../examples/next/src/app/todos/[id]/LiveStatus.tsx#L14) |
| Optimistic value through a payload wrapper | [preact/src/TodoItem.tsx](../../examples/preact/src/TodoItem.tsx#L14) |
| A mutation's `userErrors` read from a payload wrapper, shown next to the field | [session/src/Notes.tsx](../../examples/session/src/Notes.tsx#L17-L24), [session/test/Notes.test.tsx](../../examples/session/test/Notes.test.tsx) |
| A typed patch of many objects (a scalar result) | [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L73-L82) |
| `patch` of a value no mutation returns (the root's `openCount`), asked again on success | [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L79), [todos/test/App.test.tsx](../../examples/todos/test/App.test.tsx#L95-L122) |
| `insert` carrying a list and query data, `remove` | [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L28-L31), [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L54) |
| A server action's result applied with `api.accept` | [next/src/app/actions.ts](../../examples/next/src/app/actions.ts#L10-L14), [next/src/app/todos/[id]/LiveStatus.tsx](../../examples/next/src/app/todos/[id]/LiveStatus.tsx#L17) |
| Graphcache with the generated options | [pokedex/src/client.ts](../../examples/pokedex/src/client.ts#L12-L15) |
| `refetch(query)`, `refetch(feed)` | [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L44), [todos/src/AllTodos.tsx](../../examples/todos/src/AllTodos.tsx#L58) |
| `isRefreshing`: the data on screen asked again (not by a poll) | [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L44), [todos/src/AllTodos.tsx](../../examples/todos/src/AllTodos.tsx#L58-L60), [session/src/Notes.tsx](../../examples/session/src/Notes.tsx#L33), [next/src/app/inbox/Inbox.tsx](../../examples/next/src/app/inbox/Inbox.tsx#L15), [todos/test/App.test.tsx](../../examples/todos/test/App.test.tsx#L268-L329) |
| `QueryBoundary` with Retry | [pokedex/src/Root.tsx](../../examples/pokedex/src/Root.tsx#L10-L25), [rick-and-morty/src/Root.tsx](../../examples/rick-and-morty/src/Root.tsx#L10-L24) |
| `feed.error` with a retry | [pokedex/src/PokemonGrid.tsx](../../examples/pokedex/src/PokemonGrid.tsx#L32-L37), [next/src/app/Feed.tsx](../../examples/next/src/app/Feed.tsx) |
| Not running a query: a detail pane with nothing picked | [countries/src/CountryDetails.tsx](../../examples/countries/src/CountryDetails.tsx#L9-L11), [countries/test/App.test.tsx](../../examples/countries/test/App.test.tsx) |
| A polling feed | [todos/src/AllTodos.tsx](../../examples/todos/src/AllTodos.tsx#L23) |
| A polling query (`startQuery(definition, { pollInterval })`) | [session/src/Notes.tsx](../../examples/session/src/Notes.tsx#L13), [session/test/Notes.test.tsx](../../examples/session/test/Notes.test.tsx) |
| `insert: { into: feed }` and `remove: { from: feed }`, in a polled feed | [todos/src/AllTodos.tsx](../../examples/todos/src/AllTodos.tsx#L31), [todos/src/AllTodos.tsx](../../examples/todos/src/AllTodos.tsx#L42), [todos/test/App.test.tsx](../../examples/todos/test/App.test.tsx) |
| `keepPrevious` | [countries/src/useCountries.ts](../../examples/countries/src/useCountries.ts#L1-L10), [todos/src/Search.tsx](../../examples/todos/src/Search.tsx#L5) |
| Request policies | [preact/src/Viewer.tsx](../../examples/preact/src/Viewer.tsx#L25-L28), [worker/src/report.ts](../../examples/worker/src/report.ts#L32) |
| A feed by offset, by page number, by cursor | [pokedex/src/usePokedex.ts](../../examples/pokedex/src/usePokedex.ts#L11-L31), [rick-and-morty/src/queries.ts](../../examples/rick-and-morty/src/queries.ts#L13-L16), [todos/src/feeds.ts](../../examples/todos/src/feeds.ts#L8-L11) |
| A list that belongs to something | [todos/src/TodoDetails.tsx](../../examples/todos/src/TodoDetails.tsx#L30-L46) |
| Queries outside components (definitions, `api.query`, `watch`, `for await`) | [worker/src/report.ts](../../examples/worker/src/report.ts#L16-L57), [worker/src/queries.ts](../../examples/worker/src/queries.ts#L3-L7) |
| A part that may come later (no `@defer`): its own query, preloaded with the rest | [todos/src/TodoPage.tsx](../../examples/todos/src/TodoPage.tsx), [todos/src/pageQueries.ts](../../examples/todos/src/pageQueries.ts), [todos/test/TodoPage.test.tsx](../../examples/todos/test/TodoPage.test.tsx) |
| Preloading on hover | [rick-and-morty/src/CharacterCard.tsx](../../examples/rick-and-morty/src/CharacterCard.tsx#L8), [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L50) |
| Queries and feeds as signals (`api.live`) | [rick-and-morty/src/queries.ts](../../examples/rick-and-morty/src/queries.ts#L13-L47), [rick-and-morty/src/CharacterList.tsx](../../examples/rick-and-morty/src/CharacterList.tsx#L9-L46), [rick-and-morty/src/CharacterPage.tsx](../../examples/rick-and-morty/src/CharacterPage.tsx#L7-L16) |
| Server components and `<Hydrate>` | [next/src/app/todos/[id]/page.tsx](../../examples/next/src/app/todos/[id]/page.tsx#L12-L33), [next/src/api.ts](../../examples/next/src/api.ts#L9-L15) |
| Server rendering without server components (`hydrationStream()`), an api per request | [ssr/src/entry-server.tsx](../../examples/ssr/src/entry-server.tsx#L15-L75), [ssr/src/App.tsx](../../examples/ssr/src/App.tsx#L10-L16), [ssr/test/ssr.test.ts](../../examples/ssr/test/ssr.test.ts) |
| A page rendered to static HTML (`prerender`) | [todos/src/entry-server.tsx](../../examples/todos/src/entry-server.tsx#L9-L24) |
| A `<Later>` part streamed by the server after the rest of the page | [ssr/src/App.tsx](../../examples/ssr/src/App.tsx#L61-L76), [ssr/test/ssr.test.ts](../../examples/ssr/test/ssr.test.ts) |
| Testing: a screen on `mockClient()` with `requestLog` | [countries/test/App.test.tsx](../../examples/countries/test/App.test.tsx), [pokedex/test/App.test.tsx](../../examples/pokedex/test/App.test.tsx), [todos/test/App.test.tsx](../../examples/todos/test/App.test.tsx) |
| Testing: Graphcache on the fixture client | [pokedex/test/App.test.tsx](../../examples/pokedex/test/App.test.tsx) |
| Testing: `mockLive`, and the app's client set through its signal (`connect(signal)`) | [rick-and-morty/test/App.test.tsx](../../examples/rick-and-morty/test/App.test.tsx), [rick-and-morty/src/client.ts](../../examples/rick-and-morty/src/client.ts) |
| Testing: a page with `<Hydrate>` on the fixture client | [next/test/hydrate.test.tsx](../../examples/next/test/hydrate.test.tsx) |
| Testing: Vitest with the tactiql plugin | [countries/vitest.config.ts](../../examples/countries/vitest.config.ts) |
| Adopting TactiQL in an urql app: one screen moved, on the app's client | [adopt-urql/src/BookDetails.tsx](../../examples/adopt-urql/src/BookDetails.tsx#L5-L21), [adopt-urql/src/before/BookDetails.tsx](../../examples/adopt-urql/src/before/BookDetails.tsx), [adopt-urql/test/App.test.tsx](../../examples/adopt-urql/test/App.test.tsx) |
| A REST API behind the client, no GraphQL server | [rest/src/client.ts](../../examples/rest/src/client.ts), [rest/src/resolvers.ts](../../examples/rest/src/resolvers.ts), [rest/test/App.test.tsx](../../examples/rest/test/App.test.tsx) |
| Partial data: `partial: true`, a failed field `null`, `errorsOf()` naming it | [todos/src/Team.tsx](../../examples/todos/src/Team.tsx#L9-L11), [todos/test/Team.test.tsx](../../examples/todos/test/Team.test.tsx) |
| Persisted operations | [todos/tactiql.config.ts](../../examples/todos/tactiql.config.ts), [next/tactiql.config.ts](../../examples/next/tactiql.config.ts) |
| Without Vite (`Compiler.transform`) | [worker/test/run.test.ts](../../examples/worker/test/run.test.ts) |

No example shows yet [values every query can compute](queries.md#values-every-query-can-compute) in a
fragment component.

---

[All guides](README.md)
