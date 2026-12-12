# NoGQL guide

The full documentation, in reading order. New to NoGQL? Start with the
[README](../../README.md)'s example, then [Setup and build](setup.md).

| Guide | Read it for |
| --- | --- |
| [Setup and build](setup.md) | Install, `nogql.config.ts`, Vite, other bundlers, Next.js, persisted operations |
| [Reading data](queries.md) | The rules the compiler follows, query arguments, patterns, fragment arguments, query options, refetching, errors |
| [Mutations, subscriptions and the cache](mutations.md) | `startMutation`, `useAction`, optimistic updates, `patch`/`insert`/`remove`, Graphcache, client state |
| [Lists and pagination](pagination.md) | Feeds with `startPages()`, lists that belong to an object |
| [Definitions, preloading and signals](definitions.md) | Queries outside components, `connect`, reading an object by its key, `api.live` |
| [Parts that come later](later.md) | `<Later>` (`@defer`), a part of a page with its own query |
| [Server rendering](server.md) | React server components, `<Hydrate>`, server actions, signed-in apps |
| [Testing and debugging](testing.md) | The fixture client, `requestLog`, components given data, why a query fetched |
| [Costs and data flow](costs.md) | The operations snapshot, `nogql diff` in pull requests, what the compiler can follow |
| [Adopting NoGQL](adopting.md) | Moving an urql, Graphcache, Apollo Client or Relay app over one screen at a time |
| [The CLI and coding agents](cli.md) | Every `nogql` command, and the loop an agent runs with them |
| [Errors and how to fix them](errors.md) | Every `NOGQL` code with its fix |
| [Examples](examples.md) | Nine runnable apps in reading order, and where each feature is shown |
