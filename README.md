# TactiQL

TactiQL is a GraphQL client for React and Preact. **Read a field once, right where you
use it.** At build time TactiQL follows those reads through your TypeScript code and
writes the query for each screen. Your components import from `src/graphql.ts`, a module
TactiQL generates from your schema.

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
trace a read back to a query, the build fails with an error that says how to fix it.
The `todos_10fafee0:` in the query is a name TactiQL generates; your code keeps saying `todos`.
[See how conditions and lists affect what gets fetched](docs/guide/queries.md#queries).

## Quick start

### Add it to your app

You need Node.js 22.18+ and a React app on Vite with TypeScript. Save your API's `schema.graphql`
next to `package.json` and run:

```sh
npm install @tactiql/runtime @urql/core urql
npm install -D @tactiql/cli @tactiql/compiler @tactiql/vite-plugin
npx --no -- tactiql init
```

`tactiql init` generates types and helpers from your schema, adds the Vite plugin or tells you
where to put it, and writes a first component. Then
[connect it to your API](docs/guide/setup.md#render-your-first-query).

Keep the `--no --`: the npm package named plain `tactiql` is an unrelated project. For Preact,
Next.js and other bundlers, see [Setup and build](docs/guide/setup.md).

### Or try an example first

In a checkout of this repository, with Node.js 22.18+ and pnpm, add a read to the Countries example
and see what happens to its query. Once the dependencies are installed, this works offline.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm demo
```

`pnpm demo` runs the compiler on the app, adds `{country.capital}` to the row and runs it again:

<!-- $ pnpm demo -->
```diff
# Add {country.capital} to the row: src/CountryRow.tsx
-        {country.emoji} {country.name}
+        {country.emoji} {country.name} {country.capital}

# useCountriesQuery
 fragment CountryRow_country on Country {
   __typename
+  capital
   code
   emoji
   name
 }

# 2 of 3 queries stay the same
```

Then it deletes the read, and `capital` leaves the query. The edit is made in memory, so your files
stay as they are. Try another field with `pnpm demo phone`, or
[make the change yourself](examples/countries/README.md#change-one-row) in
[`CountryRow.tsx`](examples/countries/src/CountryRow.tsx#L8).

## Documentation

New to TactiQL? [Build a small app](docs/guide/tutorial.md), or add it to yours with
[Setup and build](docs/guide/setup.md). Then read
[Reading data](docs/guide/queries.md). The rest is there for when you need it.

### Start here

| Guide | Read it to learn about |
| --- | --- |
| [Build a small app](docs/guide/tutorial.md) | From an empty folder to a tested todo list, in about fifteen minutes |
| [Setup and build](docs/guide/setup.md) | Install, connect to your API (also with a token), render a first query, check it in CI |
| [Reading data](docs/guide/queries.md) | What gets fetched, and what you can pass as an argument |
| [Loading, refreshing and errors](docs/guide/loading.md) | Loading states, retry, refetching, polling, keeping old data on screen |
| [Sharing data between components](docs/guide/components.md) | Callbacks, context, and props that change what is fetched |
| [Supported patterns](docs/guide/patterns.md) | Recipes to copy, and what to write in place of refused code |
| [State and stores](docs/guide/state.md) | Keeping a selection, zustand, Preact signals |
| [Tables, charts and lodash](docs/guide/libraries.md) | TanStack Table, AG Grid, recharts, and libraries that read fields by name |

### Change data

| Guide | Read it to learn about |
| --- | --- |
| [Mutations](docs/guide/mutations.md) | Run a mutation, show that it is pending, update the screen at once |
| [Changing lists](docs/guide/lists.md) | Add, remove and reorder rows, also in connections |
| [The cache](docs/guide/cache.md) | What a mutation refetches, and the opt-in normalized cache |
| [Subscriptions](docs/guide/subscriptions.md) | Live events, and showing them in a list |
| [Client state](docs/guide/client-state.md) | Selections, drafts and other state the server does not have |

### Build bigger screens

| Guide | Read it to learn about |
| --- | --- |
| [Lists and pagination](docs/guide/pagination.md) | Load more, infinite lists, chats |
| [Lists inside an object](docs/guide/nested-lists.md) | Load more of an author's todos or an issue's comments |
| [Definitions and preloading](docs/guide/definitions.md) | Queries for route loaders, hover and scripts |
| [Queries as signals](docs/guide/signals.md) | Results in Preact signals, and switching accounts |
| [Parts that come later](docs/guide/later.md) | Show the page at once and a slow part when it arrives |
| [Server rendering](docs/guide/server.md) | React server components, `<Hydrate>`, server actions, cached pages |
| [Signed-in apps](docs/guide/signed-in.md) | Render on the server as the visitor, and read values from a cookie |
| [Rendering without server components](docs/guide/ssr.md) | Your own server, TanStack Start, React Router, Preact |
| [Deferred parts on the server](docs/guide/later-server.md) | Stream `<Later>` in HTML, or answer `@defer` yourself |

### Test and ship

| Guide | Read it to learn about |
| --- | --- |
| [Testing](docs/guide/testing.md) | Test a screen without a server |
| [Why did it fetch?](docs/guide/debugging.md) | Find what sent a request, and how to stop it |
| [Costs](docs/guide/costs.md) | Review what a change fetches in a pull request, and the bundle size |
| [What the compiler can follow](docs/guide/data-flow.md) | Which code keeps its query, and when a condition saves a fetch |
| [Persisted operations](docs/guide/persisted.md) | Send ids instead of query text |
| [Bundlers, Next.js and monorepos](docs/guide/bundlers.md) | webpack, Rspack, Rollup, esbuild, Next.js, shared packages |
| [A REST API without a GraphQL server](docs/guide/rest-api.md) | Run the queries in the browser against REST endpoints |
| [Adopting TactiQL](docs/guide/adopting.md) | Move an urql, Apollo Client or Relay app over one screen at a time |

### Look something up

| Guide | Read it to learn about |
| --- | --- |
| [Configuration](docs/guide/configuration.md) | Every option of `tactiql.config.ts` and `connect()` |
| [The CLI and coding agents](docs/guide/cli.md) | Every `tactiql` command, the editor, and working with agents |
| [Errors and how to fix them](docs/guide/errors.md) | Every `TACTIQL` code with its fix |
| [Examples](docs/guide/examples.md) | Eleven apps to run, and where each feature is shown |

### For coding agents

`tactiql init` adds a short section to your app's `AGENTS.md`, so an agent there knows when to use TactiQL and
how to check its work. `--skills` adds [skills](skills/) ([details](docs/guide/cli.md#working-with-coding-agents)).
`tactiql agents` prints the full guide for the installed version. Working on this repository: read [AGENTS.md](AGENTS.md).

## Not built yet

- **`@stream`**, a list whose items arrive one by one in one response. For a long list, use
  [a feed](docs/guide/pagination.md#pagination) that loads page by page. For a slow part of a page
  (`@defer`), use [`<Later>`](docs/guide/later.md#a-slow-part-of-a-page).
- **`<Hydrate>` for Preact**. A Preact app renders on the server with urql's `ssrExchange`. See
  [Rendering without server components](docs/guide/ssr.md#preact).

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
