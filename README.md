# nogql

A GraphQL client that doesn't feel like GraphQL. You read data like plain objects; a
compiler built on the TypeScript 7 type checker (`typescript` or `tsrs`) follows what
you read and writes the queries.

```tsx
import { startQuery } from './graphql';

export function TodoList({ limit }: { limit: number }) {
  const query = startQuery();
  const todos = query.todos({ limit });

  return todos.map((todo) => <TodoItem key={todo.id} todo={todo} />);
}
```

```tsx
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
  text
}
```

## How it works

`nogql codegen` turns your schema into a TypeScript module: object types become
interfaces, abstract types become unions of their concrete types, fields with
arguments become methods, and `startQuery()` returns the `Query` type.

The compiler then analyzes each module on its own:

- **Queries.** Every `startQuery()` call is an operation. Each property read on its
  result, however far the value travels through variables, destructuring, array
  methods and callbacks, adds a field.
- **Fragments.** Every function parameter typed with a schema type is a fragment,
  named `Module_function_parameter`. Passing data to that function (a call or JSX)
  spreads the fragment where the data came from. Queries are linked across modules.
- **Arguments.** Literal arguments are inlined. Anything else becomes a variable,
  and its expression moves into the `startQuery()` call, so it must be computable
  when the query starts.
- **Abstract types.** Narrowing by `__typename` becomes `... on Type`; the compiler
  asks the checker which types are still possible at each read.
- **Conditionals.** A read behind `if`, `&&`, `||` or `?:` gets `@include` when the
  guard can be decided as the query starts.
- **Output.** `startQuery()` receives its operation (document plus SHA-256 id), and
  `x.todos({ limit })` becomes a read of the aliased response key. Data at runtime
  is the plain JSON response.

If the compiler cannot tell which query a read belongs to, it is a compile error
rather than a field that is missing at runtime.

## Packages

| Package | |
| --- | --- |
| `@nogql/compiler` | Schema codegen, analysis, linking and code transform |
| `@nogql/cli` | `nogql codegen`, `check`, `print`, `persist` |
| `@nogql/vite-plugin` | Compiles modules in dev (with HMR across fragments) and build |
| `@nogql/runtime` | Runs compiled operations on urql; `@nogql/runtime/react` for React |

## Setup

```ts
// nogql.config.ts
import { defineConfig } from '@nogql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts', // must be included by your tsconfig
  persisted: true,
});
```

```ts
// vite.config.ts
import nogql from '@nogql/vite-plugin';

export default defineConfig({ plugins: [nogql(), react()] });
```

Wrap the app in urql's `Provider` (re-exported from `@nogql/runtime/react`) and render
components that call `startQuery()` under a `Suspense` boundary.

Requires `typescript` 7.1 or newer, or `tsrs`; set `backend` in the config to pick one.

## Persisted operations

Every operation has a stable id, sent to urql as `documentId`. With `persisted` set,
builds and `nogql persist` write the `{ id: document }` manifest for your server.
`persisted: { stripDocuments: true }` removes the query text from production bundles,
so clients send ids only. To send ids while keeping documents for a normalized cache,
use `@urql/exchange-persisted` with `generateHash: persistedHash`.

## Not there yet

- Mutations and subscriptions.
- Variables and `@include` inside fragments (they need fragment arguments).
- Data returned from a function to its caller, such as a custom hook that returns
  query data, and render props. Both are reported as compile errors today.

## Development

```sh
pnpm install
pnpm test                               # builds, then runs compiler and end-to-end tests
pnpm --filter nogql-example-todos dev   # example app
```
