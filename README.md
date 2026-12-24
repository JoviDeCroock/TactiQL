# TactiQL

TactiQL is a GraphQL client for React and Preact. **Read a field once, right where you
use it.** At build time TactiQL follows those reads through your TypeScript code and
writes the query for each screen.

For example, the row needs the text of a todo. Read `todo.text` in the row.

```tsx
// src/TodoItem.tsx
import type { Todo } from './graphql';

export function TodoItem({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}
```

The list decides how many todos to load and passes each one to the row.

```tsx
// src/TodoList.tsx
import { startQuery } from './graphql';
import { TodoItem } from './TodoItem';

export function TodoList({ limit }: { limit: number }) {
  const query = startQuery();
  const todos = query.todos({ limit });

  return <ul>{todos.map((todo) => <TodoItem key={todo.id} todo={todo} />)}</ul>;
}
```

TactiQL turns the row’s reads into a GraphQL fragment. The list includes it in one
request for all the rows.

```graphql
query TodoListQuery($limit: Int) {
  todos_10fafee0: todos(limit: $limit) {
    __typename
    id
    ...TodoItem_todo
  }
}

fragment TodoItem_todo on Todo {
  __typename
  id
  text
}
```

The `Todo` type also has `status`, `author` and `comments`. This query skips all three.
Add `{todo.status}` beside the text and every query that supplies this row picks up
`status`. Delete that read and the field drops out of any query that no longer needs it.
You only edit `TodoItem`.

TactiQL also selects `__typename` and cache keys such as `id`. If the compiler can’t
trace a schema read back to a query, it reports a build error with a fix.
[See how conditions and lists affect what gets fetched](docs/guide/queries.md#queries).

## Quick start

### Try a change locally

From a TactiQL checkout with Node.js 22.18+ and pnpm, print the Countries example’s
list query. This works offline once you’ve installed the dependencies.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter tactiql-example-countries exec tactiql print useCountriesQuery
```

Add `{country.capital}` after `{country.name}` in
[`CountryRow.tsx`](examples/countries/src/CountryRow.tsx#L8) and rerun the last command.
Look for `capital` in `CountryRow_country`. Undo the edit and print again.
The [walkthrough](examples/countries/README.md#change-one-row) shows why the details
panel still gets the capital.

### Use your own schema

In an existing React and Vite app using npm, run these commands from the app directory
with Node.js 22.18+ and your `schema.graphql` in place:

```sh
npm install @tactiql/runtime @urql/core urql
npm install -D @tactiql/cli @tactiql/compiler @tactiql/vite-plugin
npx --no -- tactiql init
```

Keep the `--no --`: the unscoped npm package `tactiql` is an unrelated project. For Preact,
Next.js and other bundlers, see [Setup and build](docs/guide/setup.md).

`tactiql init` generates schema types and helpers, sets up the Vite plugin or tells you
where to add it, and prints a component for your schema.
[Connect it to your API](docs/guide/setup.md#render-your-first-query).

## Documentation

| Guide | Read it for |
| --- | --- |
| [Setup and build](docs/guide/setup.md) | Install, `tactiql.config.ts`, Vite, other bundlers, Next.js, persisted operations, a REST API without a GraphQL server |
| [Reading data](docs/guide/queries.md) | The rules the compiler follows, query arguments, patterns, fragment arguments, query options, refetching, errors |
| [Supported patterns](docs/guide/patterns.md) | The code you can rely on, what is refused, and what to write instead |
| [Mutations, subscriptions and the cache](docs/guide/mutations.md) | `startMutation`, `useAction`, optimistic updates, `patch`/`insert`/`remove`, Graphcache, client state |
| [Lists and pagination](docs/guide/pagination.md) | Feeds with `startPages()`, lists that belong to an object |
| [Definitions, preloading and signals](docs/guide/definitions.md) | Queries outside components, `connect`, reading an object by its key, operation directives, `api.live` |
| [Parts that come later](docs/guide/later.md) | `<Later>` (`@defer`), a part of a page with its own query |
| [Server rendering](docs/guide/server.md) | React server components, `<Hydrate>`, server actions, signed-in apps |
| [Testing and debugging](docs/guide/testing.md) | The fixture client, `requestLog`, components given data, why a query fetched |
| [Costs and data flow](docs/guide/costs.md) | The operations snapshot, `tactiql diff` in pull requests, [what the runtime weighs](docs/guide/costs.md#what-the-runtime-weighs), what the compiler can follow |
| [Adopting TactiQL](docs/guide/adopting.md) | Moving an urql, Graphcache, Apollo Client or Relay app over one screen at a time |
| [The CLI and coding agents](docs/guide/cli.md) | Every `tactiql` command, and the loop an agent runs with them |
| [Errors and how to fix them](docs/guide/errors.md) | Every `TACTIQL` code with its fix |
| [Examples](docs/guide/examples.md) | Eleven runnable apps in reading order, and where each feature is shown |

The [guide's index](docs/guide/README.md) lists the same files in reading order. Each example
has a ten-minute guided README. The docs site (source in [`docs/src`](docs/src/), run it with
`pnpm docs:dev`) is a shorter tour for deciding whether TactiQL fits.

### For coding agents

Building an app with TactiQL: install the [skills](skills/) with
`npx skills add JoviDeCroock/TactiQL`, and run `tactiql agents` for the guide that matches the
installed version (`tactiql agents <topic>` for one topic). Working on this repository: read
[AGENTS.md](AGENTS.md).

## Not built yet

- **`@stream`**: a list whose items arrive one by one in one response. A list that arrives
  in pieces is a feed ([A part that may come later](docs/guide/later.md#a-part-that-may-come-later));
  `@defer` is [`<Later>`](docs/guide/later.md#a-slow-part-of-a-page).
- **`<Hydrate>` for Preact**: streaming what a server fetched into a Preact app (it renders
  on the server with urql's `ssrExchange`, see [Server components](docs/guide/server.md#server-components)).


## Packages

| Package | |
| --- | --- |
| `@tactiql/compiler` | Schema codegen, analysis, linking and code transform |
| `@tactiql/cli` | `tactiql init`, `codegen`, `check`, `print`, `why`, `diff`, `persist`, `transform`, `explain`, `agents` ([every command](docs/guide/cli.md)) |
| `@tactiql/vite-plugin` | Compiles modules in dev (with HMR across fragments and the argument check) and build |
| `@tactiql/unplugin` | The same for esbuild, Rollup, Rolldown, webpack and Rspack |
| `@tactiql/next` | `withTactiql()`: the compiler in Next.js, with Turbopack and webpack |
| `@tactiql/runtime` | Runs compiled operations on urql: `@tactiql/runtime/react` for React, `@tactiql/runtime/preact` for Preact, `@tactiql/runtime` without hooks (definitions and `connect`) |


## Inspiration

TactiQL draws on two projects. [Relay](https://relay.dev) showed that each component should
declare the data it needs, and that a compiler can combine those fragments into one query.
[GQty](https://gqty.dev) showed that reading plain objects can be all it takes to write a
query.


## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the test commands and how to run them next to
other work, and [AGENTS.md](AGENTS.md) for the rules coding agents follow here.
