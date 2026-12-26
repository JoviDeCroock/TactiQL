# Examples

Eleven small apps to run and read. Each README takes about ten minutes: the files to open first, the
query the compiler wrote from them, and a command to try.

New to TactiQL? Read `countries`, then `todos`. Then pick the one closest to your app.

| Example | Framework | What it shows |
| --- | --- | --- |
| [`countries`](../../examples/countries/README.md) | React | The smallest: one screen, a hook that owns a query, a filter and `keepPrevious` |
| [`todos`](../../examples/todos/README.md) | React | Mutations: optimistic inserts, removes and counts. Also a subscription, a polling feed and data through context |
| [`pokedex`](../../examples/pokedex/README.md) | React | A feed that loads as you scroll, a selection kept as ids, and Graphcache |
| [`rick-and-morty`](../../examples/rick-and-morty/README.md) | Preact | Filters, feeds and queries as signals, and preloading on hover |
| [`preact`](../../examples/preact/README.md) | Preact | Props that change what a component fetches, and one definition for components and a plain function |
| [`next`](../../examples/next/README.md) | Next.js | Server components, `<Hydrate>`, a server action and a streamed boundary |
| [`ssr`](../../examples/ssr/README.md) | React, Node.js | Server rendering without server components, with an api per request and a `<Later>` part |
| [`session`](../../examples/session/README.md) | Preact | Sign-in and sign-out with `connect(signal)` |
| [`adopt-urql`](../../examples/adopt-urql/README.md) | React | An urql app with one screen moved to TactiQL, before and after |
| [`rest`](../../examples/rest/README.md) | React | A REST API and no GraphQL server |
| [`worker`](../../examples/worker/README.md) | none | Queries, a mutation and a subscription in a script |

`countries`, `pokedex` and `rick-and-morty` run against public APIs that need no key. Their tests
replay recorded responses.

## Feature index

Find a feature in working code.

### Reading data

| Feature | Example file |
| --- | --- |
| A hook that owns a query, an input object built from arguments | [countries/src/useCountries.ts](../../examples/countries/src/useCountries.ts#L1-L10) |
| Components that receive data (fragments) | [countries/src/CountryRow.tsx](../../examples/countries/src/CountryRow.tsx#L4-L12), [pokedex/src/PokemonCard.tsx](../../examples/pokedex/src/PokemonCard.tsx#L12-L25), [todos/src/TodoItem.tsx](../../examples/todos/src/TodoItem.tsx#L11-L31) |
| Props that change what a component fetches (fragment arguments) | [preact/src/TodoList.tsx](../../examples/preact/src/TodoList.tsx#L15-L19), [preact/src/TodoItem.tsx](../../examples/preact/src/TodoItem.tsx#L3-L24) |
| Preact signals as arguments | [rick-and-morty/src/queries.ts](../../examples/rick-and-morty/src/queries.ts#L18-L26) |
| Data through context | [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L38), [todos/src/TodoItem.tsx](../../examples/todos/src/TodoItem.tsx#L13) |
| Keep ids in state, find the objects in the data ([pattern 3](patterns.md#patterns)) | [pokedex/src/App.tsx](../../examples/pokedex/src/App.tsx#L13-L18), [pokedex/src/Team.tsx](../../examples/pokedex/src/Team.tsx#L5-L6) |
| [Skip a query](queries.md#skip-a-query): a detail pane with nothing picked | [countries/src/CountryDetails.tsx](../../examples/countries/src/CountryDetails.tsx#L9-L11), [countries/test/App.test.tsx](../../examples/countries/test/App.test.tsx) |
| `keepPrevious` | [countries/src/useCountries.ts](../../examples/countries/src/useCountries.ts#L1-L10), [todos/src/Search.tsx](../../examples/todos/src/Search.tsx#L5) |
| Request policies | [preact/src/Viewer.tsx](../../examples/preact/src/Viewer.tsx#L25-L28), [worker/src/report.ts](../../examples/worker/src/report.ts#L32) |
| A polling query (`startQuery(definition, { pollInterval })`) | [session/src/Notes.tsx](../../examples/session/src/Notes.tsx#L13), [session/test/Notes.test.tsx](../../examples/session/test/Notes.test.tsx) |
| `refetch(query)`, `refetch(feed)` | [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L44), [todos/src/AllTodos.tsx](../../examples/todos/src/AllTodos.tsx#L58) |
| `isRefreshing`: the data on screen is asked again | [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L44), [todos/src/AllTodos.tsx](../../examples/todos/src/AllTodos.tsx#L58-L60), [session/src/Notes.tsx](../../examples/session/src/Notes.tsx#L33), [next/src/app/inbox/Inbox.tsx](../../examples/next/src/app/inbox/Inbox.tsx#L15), [todos/test/App.test.tsx](../../examples/todos/test/App.test.tsx#L263-L324) |
| `QueryBoundary` with Retry | [pokedex/src/Root.tsx](../../examples/pokedex/src/Root.tsx#L10-L25), [rick-and-morty/src/Root.tsx](../../examples/rick-and-morty/src/Root.tsx#L10-L24) |
| Partial data: `partial: true` and `errorsOf()` | [todos/src/Team.tsx](../../examples/todos/src/Team.tsx#L9-L11), [todos/test/Team.test.tsx](../../examples/todos/test/Team.test.tsx) |

### Mutations and subscriptions

| Feature | Example file |
| --- | --- |
| Pending state: `useAction` | [next/src/app/todos/[id]/LiveStatus.tsx](../../examples/next/src/app/todos/[id]/LiveStatus.tsx#L13-L17) |
| An optimistic value for the object a mutation returns | [todos/src/TodoItem.tsx](../../examples/todos/src/TodoItem.tsx#L23), [next/src/app/todos/[id]/LiveStatus.tsx](../../examples/next/src/app/todos/[id]/LiveStatus.tsx#L14) |
| An optimistic value through a payload wrapper | [preact/src/TodoItem.tsx](../../examples/preact/src/TodoItem.tsx#L14) |
| A mutation's `userErrors`, shown next to the field | [session/src/Notes.tsx](../../examples/session/src/Notes.tsx#L17-L24), [session/test/Notes.test.tsx](../../examples/session/test/Notes.test.tsx) |
| An update of many objects when the mutation returns a scalar | [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L73-L82) |
| `patch` of a value no mutation returns, such as a count | [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L79), [todos/test/App.test.tsx](../../examples/todos/test/App.test.tsx#L98-L123) |
| `insert` and `remove` in a list | [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L28-L31), [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L54) |
| A subscription, its latest event and a reducer | [todos/src/LatestTodo.tsx](../../examples/todos/src/LatestTodo.tsx#L4-L17) |
| Graphcache with the generated options | [pokedex/src/client.ts](../../examples/pokedex/src/client.ts#L12-L15) |

### Lists and pages

| Feature | Example file |
| --- | --- |
| A feed by offset, by page number, by cursor | [pokedex/src/usePokedex.ts](../../examples/pokedex/src/usePokedex.ts#L11-L31), [rick-and-morty/src/queries.ts](../../examples/rick-and-morty/src/queries.ts#L13-L16), [todos/src/feeds.ts](../../examples/todos/src/feeds.ts#L8-L11) |
| `feed.error` with a retry | [pokedex/src/PokemonGrid.tsx](../../examples/pokedex/src/PokemonGrid.tsx#L32-L37), [next/src/app/Feed.tsx](../../examples/next/src/app/Feed.tsx) |
| A polling feed | [todos/src/AllTodos.tsx](../../examples/todos/src/AllTodos.tsx#L23) |
| `insert: { into: feed }` and `remove: { from: feed }`, in a polled feed | [todos/src/AllTodos.tsx](../../examples/todos/src/AllTodos.tsx#L31), [todos/src/AllTodos.tsx](../../examples/todos/src/AllTodos.tsx#L42), [todos/test/App.test.tsx](../../examples/todos/test/App.test.tsx) |
| A list that belongs to something | [todos/src/TodoDetails.tsx](../../examples/todos/src/TodoDetails.tsx#L30-L46) |

### Outside components

| Feature | Example file |
| --- | --- |
| Queries outside components (definitions, `api.query`, `watch`, `for await`) | [worker/src/report.ts](../../examples/worker/src/report.ts#L16-L57), [worker/src/queries.ts](../../examples/worker/src/queries.ts#L3-L7) |
| Preloading on hover | [rick-and-morty/src/CharacterCard.tsx](../../examples/rick-and-morty/src/CharacterCard.tsx#L8), [todos/src/TodoList.tsx](../../examples/todos/src/TodoList.tsx#L50) |
| Queries and feeds as signals (`api.live`) | [rick-and-morty/src/queries.ts](../../examples/rick-and-morty/src/queries.ts#L13-L47), [rick-and-morty/src/CharacterList.tsx](../../examples/rick-and-morty/src/CharacterList.tsx#L9-L46), [rick-and-morty/src/CharacterPage.tsx](../../examples/rick-and-morty/src/CharacterPage.tsx#L7-L16) |
| A slow part with its own query, without `@defer` | [todos/src/TodoPage.tsx](../../examples/todos/src/TodoPage.tsx), [todos/src/pageQueries.ts](../../examples/todos/src/pageQueries.ts), [todos/test/TodoPage.test.tsx](../../examples/todos/test/TodoPage.test.tsx) |

### Server rendering

| Feature | Example file |
| --- | --- |
| Server components and `<Hydrate>` | [next/src/app/todos/[id]/page.tsx](../../examples/next/src/app/todos/[id]/page.tsx#L12-L33), [next/src/api.ts](../../examples/next/src/api.ts#L9-L15) |
| A server action's result applied with `api.accept` | [next/src/app/actions.ts](../../examples/next/src/app/actions.ts#L10-L14), [next/src/app/todos/[id]/LiveStatus.tsx](../../examples/next/src/app/todos/[id]/LiveStatus.tsx#L17) |
| Server rendering without server components (`hydrationStream()`), with an api per request | [ssr/src/entry-server.tsx](../../examples/ssr/src/entry-server.tsx#L15-L75), [ssr/src/App.tsx](../../examples/ssr/src/App.tsx#L10-L16), [ssr/test/ssr.test.ts](../../examples/ssr/test/ssr.test.ts) |
| A `<Later>` part streamed by the server after the rest of the page | [ssr/src/App.tsx](../../examples/ssr/src/App.tsx#L61-L76), [ssr/test/ssr.test.ts](../../examples/ssr/test/ssr.test.ts) |
| A page rendered to static HTML (`prerender`) | [todos/src/entry-server.tsx](../../examples/todos/src/entry-server.tsx#L9-L24) |

### Testing

| Feature | Example file |
| --- | --- |
| A screen on `mockClient()` with `requestLog` | [countries/test/App.test.tsx](../../examples/countries/test/App.test.tsx), [pokedex/test/App.test.tsx](../../examples/pokedex/test/App.test.tsx), [todos/test/App.test.tsx](../../examples/todos/test/App.test.tsx) |
| Graphcache on the fixture client | [pokedex/test/App.test.tsx](../../examples/pokedex/test/App.test.tsx) |
| `mockLive`, and the app's client set through its signal (`connect(signal)`) | [rick-and-morty/test/App.test.tsx](../../examples/rick-and-morty/test/App.test.tsx), [rick-and-morty/src/client.ts](../../examples/rick-and-morty/src/client.ts) |
| A page with `<Hydrate>` on the fixture client | [next/test/hydrate.test.tsx](../../examples/next/test/hydrate.test.tsx) |
| Vitest with the TactiQL plugin | [countries/vitest.config.ts](../../examples/countries/vitest.config.ts) |

### Setups

| Feature | Example file |
| --- | --- |
| TactiQL in an urql app, one screen moved | [adopt-urql/src/BookDetails.tsx](../../examples/adopt-urql/src/BookDetails.tsx#L5-L21), [adopt-urql/src/before/BookDetails.tsx](../../examples/adopt-urql/src/before/BookDetails.tsx), [adopt-urql/test/App.test.tsx](../../examples/adopt-urql/test/App.test.tsx) |
| A REST API, no GraphQL server | [rest/src/client.ts](../../examples/rest/src/client.ts), [rest/src/resolvers.ts](../../examples/rest/src/resolvers.ts), [rest/test/App.test.tsx](../../examples/rest/test/App.test.tsx) |
| Persisted operations | [todos/tactiql.config.ts](../../examples/todos/tactiql.config.ts), [next/tactiql.config.ts](../../examples/next/tactiql.config.ts) |
| Without Vite (`Compiler.transform`) | [worker/test/run.test.ts](../../examples/worker/test/run.test.ts) |

---

[All guides](README.md)
