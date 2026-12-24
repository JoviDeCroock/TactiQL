# TactiQL guide

With TactiQL, a component says which fields it needs by reading them. The compiler
follows the data back to `startQuery()` and builds the GraphQL document for you.

- **Try it in a checkout.** [Change one row](../../examples/countries/README.md#change-one-row)
  and watch a field appear in the list query and disappear again.
- **Start with your API.** [Set up TactiQL](setup.md) and render a query against your schema.
  If you already use urql, [move one screen over](adopting.md) on your existing client.
- **Check what a screen fetches.** [Follow a read into a query](queries.md#queries)
  or [review the cost of a change](costs.md#what-a-change-costs).

| Guide | Read it for |
| --- | --- |
| [Setup and build](setup.md) | Install, `tactiql.config.ts`, Vite, other bundlers, Next.js, persisted operations, a REST API without a GraphQL server |
| [Reading data](queries.md) | The rules the compiler follows, query arguments, patterns, fragment arguments, query options, refetching, errors |
| [Supported patterns](patterns.md) | The code you can rely on, what is refused, and what to write instead |
| [Mutations, subscriptions and the cache](mutations.md) | `startMutation`, `useAction`, optimistic updates, `patch`/`insert`/`remove`, Graphcache, client state |
| [Lists and pagination](pagination.md) | Feeds with `startPages()`, lists that belong to an object |
| [Definitions, preloading and signals](definitions.md) | Queries outside components, `connect`, reading an object by its key, operation directives, `api.live` |
| [Parts that come later](later.md) | `<Later>` (`@defer`), a part of a page with its own query |
| [Server rendering](server.md) | React server components, `<Hydrate>`, server actions, signed-in apps |
| [Testing and debugging](testing.md) | The fixture client, `requestLog`, components given data, why a query fetched |
| [Costs and data flow](costs.md) | The operations snapshot, `tactiql diff` in pull requests, what the compiler can follow |
| [Adopting TactiQL](adopting.md) | Moving an urql, Graphcache, Apollo Client or Relay app over one screen at a time |
| [The CLI and coding agents](cli.md) | Every `tactiql` command, and the loop an agent runs with them |
| [Errors and how to fix them](errors.md) | Every `TACTIQL` code with its fix |
| [Examples](examples.md) | Eleven runnable apps in reading order, and where each feature is shown |
