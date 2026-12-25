# Setup and build

Add TactiQL to a React app on Vite, render a query from your own API and check it in CI. No app or API yet?
[Build a small app](tutorial.md) starts from an empty folder.

## Setup

You need Node.js 22.18+, npm, and a React app on Vite with TypeScript. Save your API's
`schema.graphql` next to the app's `package.json`. Then run these commands in that directory:

```sh
npm install @tactiql/runtime @urql/core urql
npm install -D @tactiql/cli @tactiql/compiler @tactiql/vite-plugin
npx --no -- tactiql init
```

`tactiql init` writes these files. Commit them all:

- `tactiql.config.ts`, with the schema and the tsconfig that includes your components. In a Vite
  starter that is `tsconfig.app.json`.
- `src/graphql.ts`, generated from your schema: the types and functions your components import. Next
  to it, `src/graphql.testing.ts` has a mock client for tests.
- `src/QueryRoot.tsx`, a [`QueryBoundary`](loading.md#loading-and-errors) that shows a loading message
  while a query loads, and an error with a Retry button when it fails.
- A first component on your schema's first query field, such as `src/Todos.tsx`.
- A section in `AGENTS.md` and skills that tell [coding agents](cli.md#working-with-coding-agents) how to
  use TactiQL. Add `--no-agents` to leave them out.

It also adds `tactiql()` to your Vite plugins, before React's plugin. If it can't edit the config, it
prints the change to make.

No schema file at hand? `npx --no -- tactiql init --schema <url>` reads it from an endpoint. The
option also takes an SDL file or an introspection result (`.json`). If the endpoint needs a token, add
`--header "Authorization: Bearer $TOKEN"`; it is not saved. Add `--dry-run` to see the
changes without writing them.

### Render your first query

Start from the component that `tactiql init` wrote. Its fields depend on your schema. With the
[Todos schema](../../examples/todos/schema.graphql), a list of the first five todos looks like this:

```tsx
// src/TodoList.tsx
import { startQuery } from './graphql';

export function TodoList() {
  const todos = startQuery().todos({ limit: 5 });
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
```

In your entry point, connect to your API and wrap the component. Replace `/graphql` with your
endpoint and `TodoList` with your component.

```tsx fragment
// src/main.tsx
import { Provider } from '@tactiql/runtime/react';
import { createRoot } from 'react-dom/client';
import { connect } from './graphql';
import { QueryRoot } from './QueryRoot';
import { TodoList } from './TodoList';

const api = connect({ url: '/graphql' });

createRoot(document.getElementById('root')!).render(
  <Provider value={api.client}>
    <QueryRoot><TodoList /></QueryRoot>
  </Provider>,
);
```

If your API needs a token, add it to `connect()`. A function is called again for each request:

```ts fragment
const api = connect({
  url: '/graphql',
  fetchOptions: () => ({ headers: { authorization: `Bearer ${localStorage.getItem('token') ?? ''}` } }),
});
```

[Options of `connect()`](configuration.md#options-of-connect) lists the rest.

`QueryRoot` shows `error.message`, which is written for developers. Put your own text there before you
ship.

TactiQL runs its queries on [urql](https://github.com/urql-graphql/urql). If your app already has an
urql `Provider`, keep it and put `QueryRoot` around the component inside it.

Now check the app, print the query the compiler wrote, and start Vite:

```sh
npx --no -- tactiql check
npx --no -- tactiql print src/TodoList.tsx
npm run dev
```

The query asks for `id` and `text`, the two fields the component reads, plus `__typename`. Open the
URL Vite prints to see the list. [Reading data](queries.md#queries) shows how a child component
changes this request.

### Running the command

Use your package manager's form that never downloads a package:

| Package manager | Command |
| --- | --- |
| npm | `npx --no -- tactiql` |
| pnpm | `pnpm exec tactiql` |
| Yarn | `yarn tactiql` |
| Bun | `bunx --no-install tactiql` |

Never run plain `npx tactiql`. The npm name `tactiql` belongs to an unrelated package, and where
`@tactiql/cli` is missing, `npx` downloads and runs that one. The forms above stop with an error
instead. The same goes for TypeScript's `tsc`: use `npx --no -- tsc`.

Run it in the package that has `tactiql.config.ts`. In a monorepo that is the app, not the workspace
root.

### Versions

| Package | Version |
| --- | --- |
| `@urql/core` | 6.0.3 or later in 6.x, so its types work with GraphQL 17 |
| React | 18 or later, with `urql` 5 |
| Preact | 10.7.2 or later, with `@urql/preact` 5. Set `runtime: '@tactiql/runtime/preact'` in the [config](configuration.md) |
| TypeScript | Your own. The compiler brings the TypeScript 7 checker it needs, and the generated code type-checks under 5.x |

The samples in this guide are written for React 19. On React 18, write `<Ctx.Provider value>` in place
of `<Ctx value>`, `useContext(Ctx)` in place of `use(Ctx)`, and test with React Testing Library in
place of `prerender`.

### Preact

Install `@urql/preact` in place of `urql`, then run `npx --no -- tactiql init` as above:

```sh
npm install @tactiql/runtime @urql/core @urql/preact
npm install -D @tactiql/cli @tactiql/compiler @tactiql/vite-plugin
```

`init` sets `runtime: '@tactiql/runtime/preact'` in the config when the app has Preact and no React. The
components are written as on this page. Where a later sample imports from `urql`, import from
`@urql/preact`, and in place of `react`:

- hooks such as `useState` from `preact/hooks`
- `createContext` from `preact`
- `Suspense`, `useSyncExternalStore` and, in Preact 11, `use` from `preact/compat`
- the type `ComponentChildren` from `preact`, in place of `ReactNode`

The entry point differs:

```tsx fragment
// src/main.tsx
import { Provider } from '@tactiql/runtime/preact';
import { render } from 'preact';
import { connect } from './graphql';
import { QueryRoot } from './QueryRoot';
import { TodoList } from './TodoList';

const api = connect({ url: '/graphql' });

render(
  <Provider value={api.client}>
    <QueryRoot><TodoList /></QueryRoot>
  </Provider>,
  document.getElementById('app')!, // the id in your index.html
);
```

If your API needs a token, add the `fetchOptions` from [Render your first
query](#render-your-first-query). See also [tests](testing.md#preact) and [server rendering](ssr.md#preact) in Preact.

### Next.js

The packages and the plugin differ. Follow [the Next.js steps](bundlers.md#nextjs) in place of this
page.

### Without Vite

`@tactiql/unplugin` runs the same compiler in esbuild, Rollup, Rolldown, webpack and Rspack. See
[Without Vite](bundlers.md#without-vite).

### Manual installation

To run a commit that is not on npm yet, or to install local packages with pnpm, Yarn or Bun, see
[Manual installation](bundlers.md#manual-installation).

### An existing app

- On urql:
  [Adopting TactiQL in an app that uses urql](adopting.md#adopting-tactiql-in-an-app-that-uses-urql)
- On Apollo Client: [Coming from Apollo Client](adopting.md#coming-from-apollo-client)
- In a monorepo: [Monorepos](bundlers.md#monorepos)

## Check in CI

Commit the generated files. In CI, check them **before** the build, because a build can rewrite
them:

```sh
npm ci
npx --no -- tactiql codegen --check
npx --no -- tactiql check
npm run build
```

`codegen --check` fails when a generated file is out of date. `check` fails on any read the compiler
cannot follow. If your build skips the type check, run that as well.

To show reviewers what a pull request adds to your queries, see
[In every pull request](costs.md#in-every-pull-request).

## Upgrading and deploying

1. Update the compiler, the CLI, the runtime and the plugins together, to the same version.
2. Run `npx --no -- tactiql codegen` and review the generated files and the
   [changes to your operations](costs.md#what-a-change-costs).
3. Test a production build against the schema you will deploy.

If your client sends [persisted ids](persisted.md), load the new manifest on every server before you
serve the new assets. Keep the old ids available too: cached clients and open tabs still send them,
also after a rollback.

To go back, redeploy the previous build. If you must rebuild it, restore its manifest, lockfile and
generated files together, then run `npm ci` and `npm run build`.

## A REST API without a GraphQL server

TactiQL needs a GraphQL schema, not a GraphQL server. See
[A REST API without a GraphQL server](rest-api.md) to run your queries in the browser against REST
endpoints.

---

Next: [Reading data](queries.md) · [All guides](README.md)
