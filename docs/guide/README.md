# TactiQL guide

With TactiQL, a component says which fields it needs by reading them. The compiler follows each
read back to `startQuery()` and writes the GraphQL query for you.

New here? Take one of these routes:

- **Start from nothing.** [Build a small app](tutorial.md) in about fifteen minutes.
- **See it work.** [Change one row](../../examples/countries/README.md#change-one-row) of an example
  app and watch a field appear in its query.
- **Use your own API.** [Set up TactiQL](setup.md), then read [Reading data](queries.md).
  The same page covers [Preact](setup.md#preact). For Next.js, start at
  [Next.js](bundlers.md#nextjs).
- **Already on urql, Apollo Client or Relay?** [Move one screen over](adopting.md) and keep the
  rest as it is.
- **Stuck on an error?** Run `npx --no -- tactiql explain <code>` or look it up in
  [Errors and how to fix them](errors.md).

The first group below is enough to build a screen. Come back for the rest when you need it. Each page
shows the common case first and keeps rare ones for a last section, Details.

## Start here

| Guide | Read it to learn about |
| --- | --- |
| [Build a small app](tutorial.md) | From an empty folder to a tested todo list, in about fifteen minutes |
| [Setup and build](setup.md) | Install, connect to your API (also with a token), render a first query, check it in CI |
| [Reading data](queries.md) | What gets fetched, and what you can pass as an argument |
| [Loading, refreshing and errors](loading.md) | Loading states, retry, refetching, polling, keeping old data on screen |
| [Sharing data between components](components.md) | Callbacks, context, and props that change what is fetched |
| [Supported patterns](patterns.md) | Recipes to copy, and what to write in place of refused code |
| [State and stores](state.md) | Keeping a selection, zustand, Preact signals |
| [Tables, charts and lodash](libraries.md) | TanStack Table, AG Grid, recharts, and libraries that read fields by name |

## Change data

| Guide | Read it to learn about |
| --- | --- |
| [Mutations](mutations.md) | Run a mutation, show that it is pending, update the screen at once |
| [Changing lists](lists.md) | Add, remove and reorder rows, also in connections |
| [The cache](cache.md) | What a mutation refetches, and the opt-in normalized cache |
| [Subscriptions](subscriptions.md) | Live events, and showing them in a list |
| [Client state](client-state.md) | Selections, drafts and other state the server does not have |

## Build bigger screens

| Guide | Read it to learn about |
| --- | --- |
| [Lists and pagination](pagination.md) | Load more, infinite lists, chats |
| [Lists inside an object](nested-lists.md) | Load more of an author's todos or an issue's comments |
| [Definitions and preloading](definitions.md) | Queries for route loaders, hover and scripts |
| [Queries as signals](signals.md) | Results in Preact signals, and switching accounts |
| [Parts that come later](later.md) | Show the page at once and a slow part when it arrives |
| [Server rendering](server.md) | React server components, `<Hydrate>`, server actions, cached pages |
| [Signed-in apps](signed-in.md) | Render on the server as the visitor, and read values from a cookie |
| [Rendering without server components](ssr.md) | Your own server, TanStack Start, React Router, Preact |
| [Deferred parts on the server](later-server.md) | Stream `<Later>` in HTML, or answer `@defer` yourself |

## Test and ship

| Guide | Read it to learn about |
| --- | --- |
| [Testing](testing.md) | Test a screen without a server |
| [Why did it fetch?](debugging.md) | Find what sent a request, and how to stop it |
| [Costs](costs.md) | Review what a change fetches in a pull request, and the bundle size |
| [What the compiler can follow](data-flow.md) | Which code keeps its query, and when a condition saves a fetch |
| [Persisted operations](persisted.md) | Send ids instead of query text |
| [Bundlers, Next.js and monorepos](bundlers.md) | webpack, Rspack, Rollup, esbuild, Next.js, shared packages |
| [A REST API without a GraphQL server](rest-api.md) | Run the queries in the browser against REST endpoints |
| [Adopting TactiQL](adopting.md) | Move an urql, Apollo Client or Relay app over one screen at a time |

## Look something up

| Guide | Read it to learn about |
| --- | --- |
| [Configuration](configuration.md) | Every option of `tactiql.config.ts` and `connect()` |
| [The CLI and coding agents](cli.md) | Every `tactiql` command, the editor, and working with agents |
| [Errors and how to fix them](errors.md) | Every `TACTIQL` code with its fix |
| [Examples](examples.md) | Eleven apps to run, and where each feature is shown |

## About the samples

Most samples use the [Todos schema](../../examples/todos/schema.graphql), plus a few fields of their own
where a page needs another shape. Put your own fields in their place. Most GraphQL blocks leave out
`__typename`, which TactiQL adds to what it selects.
