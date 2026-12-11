# NoGQL

A GraphQL client that doesn't feel like GraphQL. You read data like plain objects; a
compiler built on the TypeScript 7 type checker (`typescript` or `tsrs`) follows what
you read and writes the queries.

```tsx
// src/TodoList.tsx
import { startQuery } from './graphql';
import { TodoItem } from './TodoItem';

export function TodoList({ limit }: { limit: number }) {
  const query = startQuery();
  const todos = query.todos({ limit });

  return todos.map((todo) => <TodoItem key={todo.id} todo={todo} />);
}
```

```tsx
// src/TodoItem.tsx
import type { Todo } from './graphql';

export function TodoItem({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}
```

compiles to one document, composed upwards from the components that use the data:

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
Every component the query's data is passed to adds its fields to that query's document, so
the query is one request however its reads are split across components. A read the compiler
cannot trace is a compile error with a fix, not a field missing at run time.

## Quick start

Try the Todos example from a checkout:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter nogql-example-todos dev
```

Add NoGQL to a React and Vite app (Node.js 22.18+, pnpm 12.21.0, your `schema.graphql` in
place). The `@nogql` packages are distributed from source for now, so pack them from a
checkout:

```sh
git clone https://github.com/JoviDeCroock/NoGQL.git ../NoGQL   # or use an existing checkout
pnpm --dir ../NoGQL install --frozen-lockfile
pnpm --dir ../NoGQL build
mkdir -p vendor/nogql
pnpm --dir ../NoGQL --filter '@nogql/*' pack --out "$PWD/vendor/nogql/%s.tgz"

npm install ./vendor/nogql/nogql-runtime.tgz urql@5 @urql/core@6
npm install -D ./vendor/nogql/nogql-cli.tgz ./vendor/nogql/nogql-compiler.tgz ./vendor/nogql/nogql-vite-plugin.tgz
npx nogql init
```

`nogql init` writes `nogql.config.ts`, generates `src/graphql.ts`, adds `nogql()` to the
plugins of `vite.config.ts` (or says what to add when it cannot find the one `plugins` array)
and prints the first component to write (`--dry-run` writes nothing). The
[setup guide](docs/guide/setup.md) covers the config, Preact, Next.js, other bundlers and
build caches.

## Documentation

| Guide | Read it for |
| --- | --- |
| [Setup and build](docs/guide/setup.md) | Install, `nogql.config.ts`, Vite, other bundlers, Next.js, persisted operations |
| [Reading data](docs/guide/queries.md) | The rules the compiler follows, query arguments, patterns, fragment arguments, query options, refetching, errors |
| [Mutations, subscriptions and the cache](docs/guide/mutations.md) | `startMutation`, `useAction`, optimistic updates, `patch`/`insert`/`remove`, Graphcache, client state |
| [Lists and pagination](docs/guide/pagination.md) | Feeds with `startPages()`, lists that belong to an object |
| [Definitions, preloading and signals](docs/guide/definitions.md) | Queries outside components, `connect`, reading an object by its key, `api.live` |
| [Parts that come later](docs/guide/later.md) | `<Later>` (`@defer`), a part of a page with its own query |
| [Server rendering](docs/guide/server.md) | React server components, `<Hydrate>`, server actions, signed-in apps |
| [Testing and debugging](docs/guide/testing.md) | The fixture client, `requestLog`, components given data, why a query fetched |
| [Costs and data flow](docs/guide/costs.md) | The operations snapshot, `nogql diff` in pull requests, what the compiler can follow |
| [Adopting NoGQL](docs/guide/adopting.md) | Moving an urql, Graphcache or Relay app over one screen at a time |
| [The CLI and coding agents](docs/guide/cli.md) | Every `nogql` command, and the loop an agent runs with them |
| [Errors and how to fix them](docs/guide/errors.md) | Every `NOGQL` code with its fix |
| [Examples](docs/guide/examples.md) | Nine runnable apps in reading order, and where each feature is shown |

The [guide's index](docs/guide/README.md) lists the same files in reading order. Each example
has a ten-minute guided README. The docs site (source in [`docs/src`](docs/src/), run it with
`pnpm docs:dev`) is a shorter tour for deciding whether NoGQL fits.

### For coding agents

Building an app with NoGQL: install the [skills](skills/) with
`npx skills add JoviDeCroock/NoGQL`, and run `nogql agents` for the guide that matches the
installed version (`nogql agents <topic>` for one topic). Working on this repository: read
[AGENTS.md](AGENTS.md).

## Not built yet

- **`@stream`**: a list whose items arrive one by one in one response. A list that arrives
  in pieces is a feed ([A part that may come later](docs/guide/later.md#a-part-that-may-come-later));
  `@defer` is [`<Later>`](docs/guide/later.md#a-slow-part-of-a-page).
- **Loading earlier pages** (`loadPrevious`).
- **Paginated definitions**: preloading or running a standalone `startPages()` list outside a
  component (a list that belongs to something preloads with its parent).
- **`<Hydrate>` for Preact**: streaming what a server fetched into a Preact app (it renders
  on the server with urql's `ssrExchange`, see [Server components](docs/guide/server.md#server-components)).


## Packages

| Package | |
| --- | --- |
| `@nogql/compiler` | Schema codegen, analysis, linking and code transform |
| `@nogql/cli` | `nogql init`, `codegen`, `check`, `print`, `why`, `diff`, `persist`, `transform`, `explain`, `agents` ([every command](docs/guide/cli.md)) |
| `@nogql/vite-plugin` | Compiles modules in dev (with HMR across fragments and the argument check) and build |
| `@nogql/unplugin` | The same for esbuild, Rollup, Rolldown, webpack and Rspack |
| `@nogql/next` | `withNogql()`: the compiler in Next.js, with Turbopack and webpack |
| `@nogql/runtime` | Runs compiled operations on urql: `@nogql/runtime/react` for React, `@nogql/runtime/preact` for Preact, `@nogql/runtime` without hooks (definitions and `connect`) |


## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the test commands and how to run them next to
other work, and [AGENTS.md](AGENTS.md) for the rules coding agents follow here.
