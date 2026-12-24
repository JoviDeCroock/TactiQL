# TactiQL guide

With TactiQL, a component says which fields it needs by reading them. The compiler follows each
read back to `startQuery()` and writes the GraphQL query for you.

New here? Take one of these routes:

- **See it work.** [Change one row](../../examples/countries/README.md#change-one-row) of an example
  app and watch a field appear in its query.
- **Use your own API.** [Set up TactiQL](setup.md), then read [Reading data](queries.md).
- **Already on urql, Apollo Client or Relay?** [Move one screen over](adopting.md) and keep the
  rest as it is.
- **Stuck on an error?** Run `npx --no -- tactiql explain <code>` or look it up in
  [Errors and how to fix them](errors.md).

## Start here

| Guide | Read it to learn about |
| --- | --- |
| [Setup and build](setup.md) | Install, render a first query, check it in CI |
| [Reading data](queries.md) | What gets fetched, arguments, loading and errors, refetching |
| [Sharing data between components](components.md) | Callbacks, context, and props that change what is fetched |
| [Supported patterns](patterns.md) | Recipes to copy, and what to write in place of refused code |
| [State, tables and libraries](libraries.md) | Keeping data in state or a store, table and chart libraries, lodash |

## Change data

| Guide | Read it to learn about |
| --- | --- |
| [Mutations](mutations.md) | Pending state, optimistic updates, adding to and removing from lists |
| [The cache](cache.md) | What a mutation refetches, and the opt-in normalized cache |
| [Subscriptions](subscriptions.md) | Live events, and showing them in a list |
| [Client state](client-state.md) | Selections, drafts and other state the server does not have |

## Build bigger screens

| Guide | Read it to learn about |
| --- | --- |
| [Lists and pagination](pagination.md) | Load more, infinite lists, chats, lists inside an object |
| [Definitions, preloading and signals](definitions.md) | Queries for route loaders, scripts and signals |
| [Parts that come later](later.md) | Show the page at once and a slow part when it arrives |
| [Server rendering](server.md) | React server components, streaming, server actions, signed-in apps |

## Test and ship

| Guide | Read it to learn about |
| --- | --- |
| [Testing and debugging](testing.md) | Test a screen without a server, and find out why a query was sent |
| [Costs and data flow](costs.md) | Review what a change fetches, the bundle size, what the compiler can follow |
| [Persisted operations](persisted.md) | Send ids instead of query text |
| [Bundlers, Next.js and monorepos](bundlers.md) | webpack, Rspack, Rollup, esbuild, Next.js, shared packages |
| [A REST API without a GraphQL server](rest-api.md) | Run the queries in the browser against REST endpoints |
| [Adopting TactiQL](adopting.md) | Move an urql, Apollo Client or Relay app over one screen at a time |

## Look something up

| Guide | Read it to learn about |
| --- | --- |
| [Configuration](configuration.md) | Every option of `tactiql.config.ts` |
| [The CLI and coding agents](cli.md) | Every `tactiql` command, the editor, and working with agents |
| [Errors and how to fix them](errors.md) | Every `TACTIQL` code with its fix |
| [Examples](examples.md) | Eleven apps to run, and where each feature is shown |
