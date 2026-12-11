# nogql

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

## Setup

To try the Todos example from a NoGQL checkout, run `pnpm install --frozen-lockfile`,
`pnpm build`, then `pnpm --filter nogql-example-todos dev`.

To use NoGQL in an existing React and Vite app, install the packages from a checkout.
The `@nogql` packages are currently distributed from source. From the app directory,
with Node.js 22.18 or newer, pnpm 12.21.0 and your `schema.graphql` in place:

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

Keep the tarballs referenced by the app's `package.json` alongside its lockfile so
`npm ci` works from a fresh clone. `nogql init` finds the schema (or introspects an
endpoint: `--schema <url>`), writes `nogql.config.ts`, generates `src/graphql.ts`, adds the
Vite plugin and prints every decision it took and the first component to write; `--dry-run`
writes nothing. In an app that already uses urql, see [Adopting NoGQL in an app that uses
urql](#adopting-nogql-in-an-app-that-uses-urql).

Run `nogql` in the package that has the config and depends on `@nogql/cli` (`npx nogql`,
`pnpm exec nogql`): in a monorepo, the app's package, not the workspace root, where
`pnpm exec nogql` is "command not found" (or `pnpm --filter <app> exec nogql ...`).

```ts
// nogql.config.ts
import { defineConfig } from '@nogql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts', // generated; must be included by your tsconfig
  persisted: true,
});
```

```ts
// vite.config.ts
import nogql from '@nogql/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [nogql(), react()] });
```

Wrap the app in urql's `Provider` (re-exported from `@nogql/runtime/react`) and render
components that call `startQuery()` under a `QueryBoundary` from the generated module
(`nogql init` writes `src/QueryRoot.tsx` with one): `Suspense` and an error boundary in one,
which shows a first load that fails, with a retry ([Errors](#errors)). Subscriptions need
urql's `subscriptionExchange` in the client. A component rendered under another client (a
`Provider` with a new `value`: signing out and in as someone else) starts over there: nothing
it showed, held or polled on the previous client stays on screen or is sent to it, its first
load suspends and a failure goes to its boundary, also with `keepPrevious`. A `QueryBoundary`
that shows the previous client's error starts its tree over too; an error of the client still
above stays until its retry. For Preact, set
`runtime: '@nogql/runtime/preact'`; it is built on `@urql/preact` and exports the same
functions.

The compiler runs on the TypeScript 7 type checker: the project's `typescript` when it is 7.1
or newer, otherwise `tsrs`, which `@nogql/compiler` depends on. An app on TypeScript 5 keeps
its TypeScript, its `tsc` and its lint: the generated module and the compiled code
type-check under 5.x. `backend` in the config picks one.

| Config | Default | |
| --- | --- | --- |
| `schema` | | GraphQL SDL file(s) |
| `output` | `src/graphql.ts` | The generated module you import `startQuery` and types from |
| `tsconfig` | `tsconfig.json` | |
| `backend` | the project's `typescript` 7.1 or newer, else `tsrs` | Type checker to run on |
| `runtime` | `@nogql/runtime/react` | `@nogql/runtime/preact`, or a module of your own that exports the same functions and types |
| `scalars` | `{}` | TypeScript types for custom scalars: `{ DateTime: 'string' }`. The generated module exports each as a type of that name (`import type { DateTime } from './graphql'`) |
| `persisted` | off | `true` or `{ manifest, stripDocuments: 'production' \| true \| false }`, see [Persisted operations](#persisted-operations) |
| `fragmentArguments` | `inline` | `native` also prints the fragment arguments RFC syntax, see below |
| `keyFields` | `['id']` | Selected on every object that has them; `false` to select only what you read |
| `signals` | `false` | `true`: the generated module's `connect` comes from `@nogql/runtime/signals` and has `live()`, see [Queries as signals](#queries-as-signals) |
| `serverComponents` | `false` | React server components: a hook in a function the server runs is an error (NOGQL1185), see [Server components](#server-components); `{ entries: ['src/routes/*.tsx'] }` names more files the framework runs |
| `refetch` | `{}` | How a type is read again by its key for a [list that belongs to it](#a-list-that-belongs-to-something): `{ Board: 'board' }` names a Query field that takes the type's key fields; types that implement `Node` use `node(id:)` |
| `mutationResults` | `shared` | `own`: mutations and subscriptions select only what the code reads, not what other queries read of the objects they return ([the cache](#the-cache)) |
| `tests` | `**/*.{test,spec}.*`, `**/__tests__/**`, `**/__mocks__/**`, `test/**`, `tests/**`, `e2e/**` (folders at the project's root: `src/app/e2e/` is a route), `**/*.stories.*` | Globs of the test modules: what they read of the app's data is checked and never fetched for the app (NOGQL1320), see [What a test reads](#what-a-test-reads); `[]` turns that off |
| `snapshot` | kept when `nogql.operations.graphql` is there | The operations snapshot ([What a change costs](#what-a-change-costs)): `true`, or a path, keeps it (`nogql check` fails when it is missing or stale); `false`: none |
| `later` | from the schema | `'defer'`: the server answers `@defer` although its SDL leaves the directive out, so [`<Later>`](#a-slow-part-of-a-page) can ask for a part (the directive counts as declared) |
| `graphcache` | when the package depends on `@urql/exchange-graphcache` | `true`: write `graphql.cache.ts` anyway; `'schema'`: with the whole schema in it; `false`: never ([the cache](#the-cache)) |

Paths in the config resolve against the config file's directory, also when the CLI is
pointed at it with `--config path/to/nogql.config.ts`.

### Without Vite

`@nogql/unplugin` is the same compiler for esbuild, Rollup, Rolldown, webpack and Rspack:
it generates the schema module when the build starts, compiles the modules, fails the
build on a diagnostic and writes the persisted manifest.

```ts fragment
// build.mjs
import nogql from '@nogql/unplugin/esbuild';
import { build } from 'esbuild';

await build({ entryPoints: ['src/main.tsx'], bundle: true, outdir: 'dist', plugins: [nogql()] });

// rolldown.config.ts: import nogql from '@nogql/unplugin/rolldown'; plugins: [nogql()]
// (also '@nogql/unplugin/rollup', '/webpack' and '/rspack')
```

Options: `config` (the config file), `root` (where to look for it; the bundler's working
directory by default) and `production` (for `stripDocuments: 'production'`; by default
webpack's and Rspack's `mode`, esbuild's `define` of `process.env.NODE_ENV`, else
`NODE_ENV`). In watch mode, a change to any file also recompiles the modules whose output
it changes (see [Build caches](#build-caches)), and a module created in the project (where
the tsconfig's `include` looks) or deleted from it counts as a change though nothing
imports it.

Without a bundler plugin API (`tsc`, a custom pipeline), compile the sources first:

```sh
nogql transform --out-dir build/src           # every module of the project, with source maps
nogql transform src/App.tsx --stdout          # one module
tsc -p tsconfig.json --noEmit && esbuild build/src/main.tsx --bundle --outdir dist
```

It writes every module of the project under the directory, keeping their paths relative
to the root, and writes nothing when there is an error. A compiled TypeScript module
starts with `// @ts-nocheck`: its reads use response keys the generated types do not
name, so type-check the sources, not the output. `nogql persist` writes the manifest.

### Next.js

```ts fragment
// next.config.ts
import { withNogql } from '@nogql/next';

export default withNogql({ /* your Next.js config */ });
```

`@nogql/next` compiles the project with Turbopack (`next dev`, `next build`) and with
webpack (`--webpack`). Next.js builds server components and client components as two
graphs; a definition a server component fetches holds what client components read of its
data, so both must get the same documents. With webpack, every compiler Next.js makes
shares one nogql compiler. Turbopack runs `@nogql/next/loader` in worker processes, each
with a compiler of the whole project. Both write the persisted manifest, with the
operations of both graphs: `next build` to `persisted.manifest` and to
`<distDir>/nogql/persisted-operations.json`, `next dev` to the second only (its path is
`process.env.NOGQL_MANIFEST`, see [Persisted operations](#persisted-operations)).
Options: `config`, `root` (the directory `next` runs in), `verify` (on in `next dev`) and
`buildManifest` (instead of that path). For the app router, set `serverComponents: true` in the config
([Server components](#server-components)).

A route directory created in the first seconds after a webpack `next dev` (`--webpack`)
says it is ready can answer 404 until the server restarts, with or without nogql: more
often on a busy machine, and when Next.js adds the build directory's types to
`tsconfig.json` as it starts (a new `distDir`). Restart `next dev`. It has not been seen
with Turbopack.

#### Build caches

A module's compiled output depends on other files. A query's document holds what the
modules reading its data read (a definition's readers, a context's readers, a hook's
callers) and the fragments of the components it renders; and what the compiler makes of
any of those modules is what the type checker says about it, which can come from any file
it imports, values or types: the constant a key is (`user[key]`), an interface a helper
takes, a `Pick<Todo, ...>` alias, a constant argument folded into the document, a union
of field names. So the output of a module depends on:

- every project file reachable through imports from it and from each module whose reads
  its operations hold, and the files that declare globals or augment modules;
- every module that imports one of the modules whose callers, readers, providers or
  writers its operations hold (a new caller of a hook is one);
- with `mutationResults: 'shared'` (the default), what the project's queries select on
  the types a mutation returns: its document holds those fields, so it changes when that
  list does, whichever module the change is in;
- for a call on a value whose type several modules may implement (`cell.render()`, and
  `query.todo()` on the generated types), every module writing a member of that name, and
  any module that starts writing one (a subclass, an object of that shape): a module that
  never writes a member of that name cannot change what the call runs;
- every module of the project, for a mutation that inserts its result into lists (what
  the lists' readers read is compared with what it writes);
- the schema, the generated module, the tsconfig with what it `extends` (packages in
  `node_modules` included) and the projects it `references` (which say what the
  project's files are and how imports resolve), and `nogql.config.*` with the project
  modules it imports;
- what any import resolves to: a file created or deleted (an import saved before its
  file, an `index.ts` or a `.d.ts` that appears, a file earlier in the resolution order)
  and a package that appears in `node_modules` are changes of every module.

The compiler records these as it analyzes: everything it asks about another module goes
through one place, which notes the module, so a new kind of input cannot be left out.
That bounds what a change can alter. After a change, the plugins compile again the modules
within the bound (and the operations a module importing the changed file can start
feeding), and report only those whose output did change: a dev server updates those
modules and nothing else.

An edit costs what it changes, not the size of the app. What each module's queries and
fragments select is kept from one edit to the next (type and field names, nothing of the
type checker's) and computed again only for the modules a change can alter; the shared
fields of a type are put together from those, and a mutation or subscription whose
document read them is compiled again when one of those lists changes. On
the bench's app (`packages/compiler/bench`), saving a utility module or a leaf component
costs the same number of type checker requests at 200 modules as at 800 (about 250); a
component every page renders costs in proportion to the documents that change; a global
`.d.ts`, the schema, the config or the tsconfig costs as much as compiling every module
again. `node packages/compiler/bench/edit-profile.ts --edit leaf` says where an edit's requests
go. A cache that keys a module by its own text alone would serve an
old document. The plugins take part in each cache, nothing to configure:

| Tool | Cache | How it stays correct |
| --- | --- | --- |
| Vitest (Vite plugin) | `fsModuleCache` on disk; watch mode | The key includes a digest of the compiled output, a module with errors is not cached; in watch mode a change reruns the tests of the modules whose output it changes |
| Vite dev server | module graph; restarts | Modules whose output a change alters are updated with it, files created and deleted included; a restart compiles again. Files it does not watch (a tsconfig in `node_modules` the project extends, a package the project imports that is not installed yet) are polled. The dependency optimizer only bundles `node_modules`, which nogql does not compile |
| `vite build --watch`, Rolldown, Rollup watch, esbuild `context().watch()` and `context().rebuild()` | transformed modules between builds | The compiler watches the project's files and include directories. Adding, editing or removing a reader can change the operation even when the bundle never imports that reader. |
| Rollup `cache` option | modules of an earlier build | Project modules are compiled again in a new build; `node_modules` stays cached |
| webpack, Rspack (`cache: { type: 'filesystem' }`, persistent cache) | modules in memory and on disk | Each file an output depends on is a loader dependency; a module with operations is not cacheable (it can take reads from a module that only starts running it) |
| Next.js: Turbopack (its file system cache in `next dev` and `next build`), webpack | modules in memory and on disk | Each file an output depends on is a loader dependency; a module with operations depends on every module of the project and on the directories it is in (`src/**`), so a file created or deleted there (a new route reading a definition) compiles it again. Each Turbopack worker, and each webpack compilation, first looks at the project's files on disk (modification times, and the directories for files created or deleted) |

A change of `nogql.config.*` (or of a module it imports) while a dev server, a watcher or
`nogql check --watch` runs loads it again, writes the generated module and compiles every
module again; a config that does not load (a syntax error, a `refetch` that does not fit
the schema) is reported and the last one that loaded stays in use. A different `backend`
takes a restart. The tools that do not follow changes at all: `nogql check`, `print`,
`why`, `transform` and `persist` without `--watch`, and builds without watch mode, which
read everything when they start.

An import whose case differs from the file's name (`./todorow` for `TodoRow.tsx`) is
NOGQL1260 rather than corrected: on a case-insensitive volume it works, but the module is
then known by two names, and on a case-sensitive one it does not resolve. The checker
keeps the name it met first, which names the module's fragments, so a dev server or
watcher starts it again when a module that had such an import changes.

`nogql transform --json` lists each module's `dependencies` (the files above) and
`dependents` for a pipeline that keeps outputs between runs (`nogql transform --help`). A cache outside these
(a task runner caching a build, a custom transform cache) must key on every source of the
TypeScript project and the schema, not on one module.

## Adopting NoGQL in an app that uses urql

Move one screen and keep the rest of the app on urql: NoGQL runs on urql, so the screen runs on
the app's own client. In the app's directory, with the tarballs packed as in [Setup](#setup):

```sh
npm install ./vendor/nogql/nogql-runtime.tgz
npm install -D ./vendor/nogql/nogql-cli.tgz ./vendor/nogql/nogql-compiler.tgz ./vendor/nogql/nogql-vite-plugin.tgz
npx nogql init            # --dry-run first shows what it would do, and writes nothing
```

The app keeps its TypeScript (5.x too), its `tsc` and its lint: the compiler runs on `tsrs`,
which `@nogql/compiler` brings, and what it generates type-checks under 5.x. `nogql init`
prints every decision it takes. It finds the schema (else `nogql init --schema <url>`
introspects the endpoint; `--header "Authorization: Bearer $TOKEN"` is sent and written
nowhere), the tsconfig that includes `src/` (a `tsconfig.json` that only references
`tsconfig.app.json` is followed; a `baseUrl` in it, which TypeScript 7 dropped, the compiler does
not follow, and init says what to write instead: `paths`), adds `nogql()` to `vite.config.ts` when the edit is
unambiguous and prints the two lines otherwise, adds the generated files to the
`globalIgnores([...])` of an ESLint config that has one (as create-vite's does; ESLint's default
settings warn about their `/* eslint-disable */` otherwise) and says to elsewhere, and finds the app's urql `Provider` and
client: it adds no second client. It writes `nogql.config.ts`, `src/graphql.ts` (and
`graphql.testing.ts`, `graphql.cache.ts` with Graphcache) and `src/QueryRoot.tsx`, nothing
the app already has, and prints the first component to write, on the schema's first query
field. Run again, it writes nothing. Once the first screen reads data, `nogql codegen
--snapshot` writes the operations snapshot, `nogql.operations.graphql`, which `nogql codegen`
and the Vite plugin keep from then on; commit it, and a pull request shows what a change
costs ([What a change costs](#what-a-change-costs)).

One screen before and after ([`examples/adopt-urql`](examples/adopt-urql/README.md) runs both,
on one client, with tests):

```tsx fragment
// Before: src/BookDetails.tsx on urql
const BookQuery = gql`
  query Book($id: ID!) {
    book(id: $id) { id title year author { id name } }
  }
`;

export function BookDetails({ id }: { id: string }) {
  const [{ data, fetching, error }] = useQuery<BookData>({ query: BookQuery, variables: { id } });
  if (fetching) return <p>Loading book…</p>;
  if (error) return <p role="alert">{error.message}</p>;
  if (!data?.book) return <p>Not found</p>;
  return <h2>{data.book.title} ({data.book.year}), by {data.book.author.name}</h2>;
}
```

```tsx fragment
// After: src/BookDetails.tsx on NoGQL, rendered inside <QueryRoot> under the same Provider
import { startQuery } from './graphql';

export function BookDetails({ id }: { id: string }) {
  const query = startQuery();
  const book = query.book({ id });
  if (!book) return <p>Not found</p>;
  return <h2>{book.title} ({book.year}), by {book.author.name}</h2>;
}
```

- **Shared**: the client of the `Provider` above the screen, so its exchanges (an auth
  exchange, retries, persisted queries if the app has them) and its cache. With Graphcache,
  what the urql screens fetched answers the NoGQL query without a request when it has every
  field, and the other way round; spread the generated `graphcache` into the app's
  `cacheExchange({ ...graphcache, ...yours })` so both key the same types, and add
  `afterCacheExchange()` from `@nogql/runtime` right after it, so nogql sees what Graphcache
  forwards ([Coming from urql and Graphcache](#coming-from-urql-and-graphcache)); without it, a
  NoGQL screen whose query Graphcache asks again and then drops (an answer moved what it reads
  to objects the cache lacks) shows its loading state for good in production, and the line that
  fixes it is `exchanges: [cacheExchange({ ...graphcache, ...yours }), afterCacheExchange(), fetchExchange]`.
  With urql's document
  cache each query is its own document, as two `useQuery` documents are.
- **A mutation written with `useMutation`, and NoGQL queries**: the document cache asks again
  every query whose result has the type the mutation returns, the NoGQL ones too; Graphcache
  applies the result and the app's `updates`, and NoGQL queries read the cache as `useQuery`
  does. **A NoGQL mutation, and `useQuery` screens**: the same, the other way round; under the
  document cache NoGQL also refetches its own queries that can hold the type in a list
  ([Coming from urql and Graphcache](#coming-from-urql-and-graphcache)).
- **Going back**: delete the component (and `QueryRoot`, `nogql.config.ts`, the generated
  files and the `nogql()` line); nothing else of the app was changed.

## The rules

`nogql codegen` (run by `init`, the Vite plugin and the CLI) turns your schema into a
TypeScript module: object types become interfaces, abstract types become unions of
their concrete types, fields with arguments become methods (a non-null field whose
arguments are all optional is also a plain property: `query.todos` or
`query.todos({ limit: 5 })`), and `startQuery()` returns the `Query` type. The compiler
then follows every read:

1. **Read schema data from `startQuery()`, a mutation or subscription result, or a
   parameter of the function you are in.** However far a value travels (variables,
   destructuring, array methods, callbacks), each property you read adds a field.
2. **A function parameter typed with a schema type is a fragment**, named
   `Module_function_parameter`. Passing data to that function, as a call or JSX,
   spreads the fragment where the data came from (one that selects nothing, like a helper
   that hands its parameters back in an object, is left out). Queries are linked across modules.
   `Todo | undefined` is a fragment too. A parameter typed structurally
   (`{ name: string }`) takes schema data or plain objects and selects exactly the
   fields its type names, where the data is passed, also where the call may run it among others
   (an implementation of an interface method, a registry's cell, a callback; a type parameter by its constraint).
3. **Fields with arguments are methods with an object literal**: `todo.comments({ first: 2 })`,
   or a value whose type has only the field's arguments as properties (`query.repository(repo)`
   with `repo: { owner: string; name: string }`, the required ones not optional), read member by member;
   also spread into a literal (`{ ...paging, offset: 1 }`, a later member wins) and one of
   several (`big ? LARGE : SMALL`, `paging ?? DEFAULT`, sending what either holds). A `let`
   assigned only before `startQuery()`, in the same function and not in a loop around it, is final there.
   Literals, and arithmetic or concatenation over them and constants (`PAGE + 1`,
   `` `%${PREFIX}%` ``), are inlined; anything else becomes a variable named after what
   it holds (`$continent` for `props.continent`, `$shown` for `shown.value`, else the
   input fields it is written at: `$filter_name_eq`), whose expression moves into
   the `startQuery()` call, so it must be computable when the query starts (see
   [what an argument may be](#what-a-query-argument-may-be)). An argument written under
   a guard (`p.opts ? q.todos({ limit: p.opts.limit }) : []`, or after an early
   `return`) is computed under the same guard there.
4. **Conditional reads** behind `if`, `&&`, `||` or `?:` get `@include` when the guard
   can be decided as the query starts, and are fetched regardless when it cannot.
5. **Narrowing by `__typename`** becomes `... on Type`; the checker says which types
   are still possible at each read.
6. **Data is the plain JSON response.** `startQuery()` receives its operation
   (document and SHA-256 id) and `x.todos({ limit })` becomes a read of the aliased
   response key. Keep local state next to the data (`{ ...todo, editing: true }`).

If the compiler cannot tell which query a read belongs to, that is a compile error,
never a field that is missing at runtime. Every error is listed
[below](#what-is-an-error-and-how-to-fix-it) with its fix.

In development, the runtime also wraps the data it hands out: reading a field that
is not in the response throws (naming the operation, the field and the path) instead
of returning `undefined`. That catches what static analysis cannot see, such as a
cast through `any` or code outside the TypeScript project. It is off when
`NODE_ENV` is `production`, so bundlers remove it; `setRuntimeGuard(false)` from
`@nogql/runtime` turns it off. The structured clone algorithm cannot copy the wrapped
data, so the guard also wraps `structuredClone`, `postMessage`, `history.pushState` /
`replaceState` and IndexedDB's `put` / `add` / `update`: when one of them throws
`DataCloneError` for a value that holds query data, it is called again with the plain
data. Two places it cannot reach still throw `DataCloneError: #<Object> could not be
cloned` in development only: `postMessage` to another window (`parent`, an iframe), and
a reference to one of those functions taken before the first query returned. Pass
`unguarded(todo)` from `@nogql/runtime` there, which is the data itself.

Arguments get the same net. The compiler moves argument values to where the query
starts and rejects the writes it sees change them before the read; in development and
tests (the Vite plugin in `serve`, which includes Vitest, or `verify: true`, see
[Assumptions](#assumptions)) the compiled read also computes them where you wrote them and
throws when they differ from what the query was started with, naming the operation, the
argument and both values. It
compares with the values as they were sent, so an input object changed in place
afterwards counts as a change; a read off a copy of the data (`{ ...todo }`) is not
checked. Inside a component that receives data it compares with the value the parent
passed, or the default of its parameter when the parent left it out; a component one
query renders twice with different values is compared with the values passed where the
data it reads came from. A field
behind a condition that changed after the start (`show && q.todos(...)` with `show`
turned on later) is missing from the response, and the guard says so. Build output is
unchanged (same documents and ids, plain reads), and `setRuntimeGuard(false)` turns the
check off too.

## Queries

`startQuery()` runs while rendering, follows the rules of hooks and suspends until the
data is there. Everything the component and the components it passes data to read is
one request:

```tsx
// src/TodoList.tsx
import { startQuery } from './graphql';
import { TodoItem } from './TodoItem';

export function TodoList({ limit, showComments }: { limit: number; showComments: boolean }) {
  const query = startQuery();
  const todos = query.todos({ limit });            // $limit, computed from the prop
  return todos.map((todo) => (
    <li key={todo.id}>
      <TodoItem todo={todo} />                    {/* spreads TodoItem's fragment */}
      {showComments && todo.comments({ first: 2 }).map((c) => c.body)}  {/* @include */}
    </li>
  ));
}
```

```tsx
// src/TodoItem.tsx
import type { Todo } from './graphql';

export function TodoItem({ todo }: { todo: Todo }) {
  return <span>{todo.text}</span>;
}
```

To run a query outside a component (a route loader, a hover handler, a script), define
it with `defineQuery()`: see [Queries outside components](#queries-outside-components).

### What a query argument may be

Allowed: literals, props and parameters (of a component or a hook), state, module
constants, and expressions over them: `onlyOpen ? 'OPEN' : null`, `page * size`,
`filter.status`. `null` or `undefined` for an optional argument is fine.

```tsx
// src/TodoPage.tsx
import { startQuery } from './graphql';

const PAGE_SIZE = 20;

export function TodoPage({ onlyOpen, page }: { onlyOpen: boolean; page: number }) {
  const todos = startQuery().todos({ status: onlyOpen ? 'OPEN' : null, limit: page * PAGE_SIZE });
  return todos.map((todo) => <p key={todo.id}>{todo.text}</p>);
}
```

```graphql
query TodoPageQuery($status: Status, $limit: Int) {
  todos_69f11702: todos(limit: $limit, status: $status) { id text }
}
```

Not allowed: function calls (`Number(x)`: compute the value before `startQuery()`, as
`const limit = Number(x)`, and pass `limit`; a hook's parameter may be any value,
`useInbox(useDeferredValue(x))`), query data (`todo.id` from
the same query: start a second query in a child that takes the id), and bindings
reassigned later. A mutation's arguments must be known when it is sent.
Inside a component that receives data (a fragment), field arguments must be literals, the
component's own props (with literal defaults), or [values every query can compute for
itself](#values-every-query-can-compute): a module-level const, a module-level signal's
`.value`, `useContext()` of a module-level context.

**An argument is computed when the query starts. Do not change what it reads before the
read** (components must be pure anyway). The compiler rejects the cases it can see: a write
after `startQuery()` to the value an argument reads, or to a property on the way to it,
through the binding itself or another name it follows for certain (`const a = p`,
`const { o } = p`, a copy or literal that holds it, `items.forEach((item) => ...)`, a
function of the project that writes its parameter). The error is at the write
(`` `p.n++` at line 12 changes "p.n" after that ``): compute the final value first, or
change a copy. Writing a property of the same name on another object compiles (a canvas, a
ref, an event, a draft, `{ ...p }`, a class instance made in the render), and so does a
write after the read or on a way out before it. In development and tests nogql checks every
argument at the read and throws if it changed, naming the operation, the argument and both
values: that catches what the compiler cannot see, so keep it on in your tests (see
[Assumptions](#assumptions)).

```tsx error NOGQL1004
// src/Bumped.tsx
import { startQuery } from './graphql';

export function Bumped({ filter }: { filter: { limit: number } }) {
  const q = startQuery();
  filter.limit++; // NOGQL1004: changes what the argument reads after the query starts
  return q.todos({ limit: filter.limit }).length;
}
```

```tsx
// src/Sized.tsx
import { startQuery } from './graphql';

export function Sized({ limit }: { limit: number }) {
  const q = startQuery();
  const style = { limit: 0 };
  style.limit = limit * 2; // another object: fine
  return <p style={{ width: style.limit }}>{q.todos({ limit }).length}</p>;
}
```

```tsx error NOGQL1004
// src/Limited.tsx
import { startQuery } from './graphql';

export function Limited({ limit }: { limit: string }) {
  return startQuery().todos({ limit: Number(limit) }).length; // NOGQL1004: compute it first
}
```

```tsx
// src/Counted.tsx
import { startQuery } from './graphql';

export function Counted({ limit }: { limit: string }) {
  const count = Number(limit);
  return startQuery().todos({ limit: count }).length;
}
```

Arguments and the conditions around a read are computed again where the query starts:
they are assumed stable and free of effects until the read (see [Assumptions](#assumptions)).

When an argument changes, the query starts again: the component suspends (the nearest
`<Suspense>` shows its fallback) and a `startPages()` list starts over from its first page.
To keep what is on screen until the new data is in, start it with `keepPrevious: true`
([Query options](#query-options)), in React and Preact alike; with React,
`useDeferredValue(value)` (pattern 7) or `startTransition` (pattern 6) work too.

`nogql why <file>:<line>:<column>` on an argument says which variable of which operation it
becomes and the expression computed where the query starts, or the literal it was folded into.

### Preact signals

Signals of `@preact/signals` (and `-core`, `-react`) are state: `.value` and `.peek()` of a
signal from `useSignal()`, `useComputed()`, a module's `signal()` or `computed()`, or a
prop are known when the query starts, as arguments and as guards. Setting `.value` in an
event handler or an effect re-renders the component, which starts the query again with
the new value; setting it while rendering, before the read, is the stale write of the rule
above (NOGQL1004).

```tsx fragment
// src/TodoSearch.tsx
import { useSignal } from '@preact/signals';
import { startQuery } from './graphql';

export function TodoSearch() {
  const limit = useSignal(10);
  const details = useSignal(false);
  const todos = startQuery().todos({ limit: limit.value });           // $limit
  return (
    <div>
      <button onClick={() => (limit.value += 10)}>More</button>
      <button onClick={() => (details.value = !details.value)}>Details</button>
      {todos.map((todo) => <p key={todo.id}>{todo.text} {details.value && todo.status}</p>)}  {/* @include(if: $details) */}
    </div>
  );
}
```

### Values every query can compute

A currency or a locale is global: threading it as a prop through every component down to
the one that reads `price({ currency })` is busywork. Inside a component that receives data
(and a hook it calls), a field argument or a condition may also be a value every query can
compute for itself:

- a module-level `const`, exported or in the same module (`AVATAR.size`), also read through a
  namespace import (`settings.AVATAR.size`); a `static` property of a module-level class
  (`Config.size`); a member of an object a module exports as its default (`defaults.size`);
- a module-level signal's `.value` or `.peek()` (`currency.value`);
- `useContext(Ctx)` or `use(Ctx)` of a context that is a module-level `const`, and its members;
- operators over these and literals, without other calls.

```tsx
// src/settings.ts
import { createContext } from 'react';
export const AVATAR = { size: 32 };
export const Density = createContext<'compact' | 'comfortable'>('comfortable');

// src/CommentAuthor.tsx
import { useContext } from 'react';
import type { User } from './graphql';
import { AVATAR, Density } from './settings';
export function CommentAuthor({ user }: { user: User }) {
  const density = useContext(Density);
  return <img src={user.avatar({ size: density === 'compact' ? 16 : AVATAR.size })} alt={user.name} />;
}

// src/CommentList.tsx
import { CommentAuthor } from './CommentAuthor';
import { startQuery } from './graphql';
export function CommentList({ id }: { id: string }) {
  const comments = startQuery().todo({ id })?.comments({ first: 5 }) ?? [];
  return comments.map((comment) => <p key={comment.id}><CommentAuthor user={comment.author} /> {comment.body}</p>);
}
```

Such a value becomes a variable of every operation that includes the fragment, and the
query computes the same expression where it starts, importing what it reads (an import the
transform adds; a binding of another module must be exported, NOGQL1135). A condition on one
(`CFG.detailed && user.email`, `if (!detailed) return null;` before the read) becomes
`@include(if: $detailed)` wherever the read is: in a component that receives data, a hook's
caller, a context's reader, a definition's reader. The rule for every condition: one the query
can compute where it starts is an `@include`, anything else (a reader's own prop or state, a
call) selects the field regardless. A fragment's `.peek()` is computed as `.value` where the
query starts: the component that starts it subscribes, so a change starts it again, with the
value the reader then peeks. In the component that starts the query, its own `.peek()`, in a
condition (`showDescription.peek() && project.description`, an `@include`) or an argument, is
computed as written when it renders: `.peek()` does not subscribe the component, so setting
the signal starts nothing until something else re-renders it (read `.value` for that). In the
component that starts the query, a `useContext(Ctx)` it
reads after `startQuery()` (`const settings = useContext(Settings)`) is such a value too. `nogql print`
prints what the query computes and where it is read (`# $size: Int! = ... (ambient, read in
src/CommentAuthor.tsx)`, and `read as` the reader's own text when it differs), and
`nogql why` on the argument names it. Nothing passes it on the way down: a render callback
need not forward it. A field argument is a prop as the parent passes it, or such a value,
also passed on as a child's prop by a component that receives data (`<Avatar
user={todo.author} size={AVATAR.size} />`: computed where the query starts, checked on the
way like the child's own read, with the child's literal default where it is `undefined`, at
every level: `{ size = 32 }`, `{ options: { size = 32 } = {} }` given `options={{ size:
AVATAR.size }}` or `options={AVATAR}`, `show = true`). Operators combine props and literals (see [Fragment
arguments](#fragment-arguments)), or such values and literals, not both: `n + CFG.size`
mixes a prop with a module-level value, and is NOGQL1005, which names both; such a value passed
beside a prop into one computation of the child (`<Sum a={extra} b={CFG.size} />`) is NOGQL1012
with the same advice: pass `CFG.size` in as a prop too, from the component that starts the
query as `n` is, or compute the value there and pass the result.

Signals and module constants are the same object everywhere, so this is always sound;
setting the signal re-renders the component that starts the query (it reads the signal now),
which starts it again with the new value, once (`keepPrevious: true` keeps the page on
screen meanwhile). The value is computed before the reader renders, so the compiler checks
the way from where the query starts to the read: the function that starts it after
`startQuery()` (a hook until it returns the data, a provider's component until the
provider), the components between, a component the reader is the children of
(`<Layout>{element}</Layout>`) or another prop of (`<Layout header={element} />`), a
project function the element is handed to (`wrap(element)`), and the reader before the read
(a hook's caller after the call, a context's reader, and, for one that gets its data through
a context, what the provider of the data holds around it, followed down through the
components it renders, in any module, and what they put around their `children` and other
element props). A write to the value there while rendering is an error at the write
(NOGQL1004, the read related): `CFG.size = 64`, `currency.value = 'USD'`, through an alias,
`++`, `Object.assign`, `delete`, a project function that does one. A write in an event
handler or an effect runs after rendering and is fine; set a signal there. A context is
read again where the query starts, which gives the reader the same value unless a provider
of that context sits on that way: where the compiler sees one, that is an error
(NOGQL1137), whatever its props (`<Ctx {...rest}>` provides too). Otherwise the development
check throws at the read, naming the context: the argument check, or, for a condition, the
read of the field it left out. A context made in a component, or read through anything but a
module-level `const`, is NOGQL1136. `defineQuery()` runs outside components, where no context
can be read: a fragment reading a context cannot be spread from a definition's data
(NOGQL1138; pass the value as the definition's argument and as a prop), while signals and
constants are evaluated when the definition runs. A prop is still the default: reach for
these only for what is truly global.

### Data through context

A context whose value holds schema data (directly, `createContext<User | null>(null)`, or as
members of an object, `{ viewer, signOut }`) is followed: what every `useContext(Ctx)`,
`use(Ctx)` (React's or Preact's, under any name: `React.useContext`, `import { useContext as
uc }`) and `<Ctx.Consumer>` in the project reads from its schema parts is merged into the
selection of every provider of it, the way what a hook's callers read is merged into the
hook's query (`nogql print` shows `# merges … (Greeting, read through Viewer)`, `nogql why`
names the provider's operation). Unlike state and refs, a provider gives its value again on
every render, so it is never data of an older query.

```tsx
// src/ViewerProvider.tsx
import { createContext, useMemo, type ReactNode } from 'react';
import { startQuery, type User } from './graphql';
export const Viewer = createContext<{ viewer: User; signOut: () => void } | null>(null);
export function ViewerProvider({ children, onSignOut }: { children: ReactNode; onSignOut: () => void }) {
  const viewer = startQuery().viewer;
  const value = useMemo(() => ({ viewer, signOut: onSignOut }), [viewer, onSignOut]);
  return <Viewer value={value}>{children}</Viewer>;
}

// src/Greeting.tsx
import { use } from 'react';
import { Viewer } from './ViewerProvider';
export function Greeting() {
  const session = use(Viewer);
  return session && <button onClick={session.signOut}>Sign out {session.viewer.name}</button>;
}
```

```graphql
query ViewerProviderQuery { viewer { id name } }
```

- **The context** is a module-level `const` made with `createContext()` (React or Preact).
  Its default must hold no schema data (`null` or `undefined` there, or `[]`, `new Map()`,
  judged by what is written, not by the type): a reader outside every provider reads the
  default, and nothing is selected for it (NOGQL1139). Its value holds schema data as the
  query returns it, directly or in members of objects up to three levels down; the object
  type may be written as an intersection (`Session & { depth: number }`), a union of object
  types (the members they share), an alias, `Partial<>`, `Readonly<>` or `Pick<>`, or one of
  those or a primitive (`{ viewer } | string`: readers narrow it with `typeof` before they read
  a member; a type guard is not followed into, NOGQL1007; a provider of a string gives them
  nothing to read). A member a
  provider's object literal leaves out, or an empty `[]`, gives its readers nothing to read.
  In a `Map`, a `Set` or a record keyed by strings it is not followed, and a read of it is
  NOGQL1001 saying so: provide the list and look the item up in the reader. Any other type
  that holds schema data (members further down) is NOGQL1001
  naming the context and the type: change the type.
- **Providers** are `<Ctx.Provider value={x}>` and `<Ctx value={x}>`, where `x` is query data,
  an object literal or `useMemo(() => ({ ... }), deps)` holding it, or a prop that is a
  fragment (compound components: `<Tabs product={product}>` providing it to its panels).
  An object is taken apart by member however it is made (in place, in `useMemo`, in a
  `const`, `{ ...base, todos }`, `a ? { ... } : { ... }`): a reader's `session.todos` selects
  on the `todos` member only.
  A value narrowed to one type of a union or interface (`result.__typename === 'User' &&
  <Person value={result}>`) gets the readers' fields under `... on User`. A reader may provide
  the context again (`<Ctx value={{ ...ctx, extra }}>`): the same data on the way down. A value
  the compiler cannot follow, or the context used as a value anywhere else (where it could be
  provided out of sight), is NOGQL1139.
- **Readers add their fields to every provider's query**, whichever provider is above them at
  runtime; a reader with no provider in the project compiles and selects nothing. Their field
  arguments must be constants or values every query can compute (NOGQL1005): there is no way
  to compute a reader's own value where a provider's query starts. `<Ctx.Consumer>` takes a
  function written in place or named (a declaration, a `const`, `useCallback`, `useMemo`, an
  import, `a ? f : g`); a function the compiler cannot find the code of (a prop, what a call
  returns) is NOGQL1139: write it in place, or read with `useContext(Ctx)`.
- **A feed** (what `startPages()` returns) is followed the same way, as the value
  (`createContext<Feed | null>(null)`, `<FeedContext value={feed}>`) or a member of it
  (`{ feed, filter }`, also in `useMemo`), read with `useContext(FeedContext)!` or through a
  hook of the project that returns that: what a reader reads of the items of `feed.pages`
  joins the pages operation of each provider's feed (and the parent's query, for a feed
  under an object), `hasMore`, `loading`, `error`, `loadMore()` and `refetch(feed)` select
  nothing, and `insert: { into: feed }` in a reader is checked against what the readers of
  every provider's feed read.
- Editing a reader recompiles the modules of the providers' queries (hot reload included).

```tsx error NOGQL1139
// src/Remembered.tsx
import { createContext, useState, type ReactNode } from 'react';
import type { User } from './graphql';
export const Picked = createContext<User | null>(null);
export function Remembered({ children }: { children: ReactNode }) {
  const [user] = useState<User | null>(null);
  return <Picked value={user}>{children}</Picked>; // NOGQL1139: state is not followed
}
```

## Patterns

The examples use the schema of `examples/todos`. Each pattern compiles as shown (a test
checks it, and the same patterns are in the agent guide). Documents are what
`nogql print` prints, on fewer lines and without the `__typename` nogql adds to every
selection.

**1. A hook that owns a query, read by a list and a child component.**

```tsx
// src/useOpenTodos.ts
import { startQuery } from './graphql';
export function useOpenTodos(limit: number) {
  return startQuery().todos({ limit, status: 'OPEN' });
}

// src/OpenTodos.tsx
import { TodoRow } from './TodoRow';
import { useOpenTodos } from './useOpenTodos';
export function OpenTodos() {
  const todos = useOpenTodos(10);
  return <ul>{todos.map((todo) => <TodoRow key={todo.id} todo={todo} />)}</ul>;
}

// src/TodoRow.tsx
import type { Todo } from './graphql';
export function TodoRow({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}
```

```graphql
query useOpenTodosQuery($limit: Int) {
  todos_27b4e5cb: todos(limit: $limit, status: OPEN) { id ...TodoRow_todo }
}
fragment TodoRow_todo on Todo { id text }
```

**2. A presentational component typed structurally**: it takes any object with a name.

```tsx
// src/AuthorBadge.tsx
export function AuthorBadge({ author }: { author: { name: string } }) {
  return <b>{author.name}</b>;
}

// src/CommentItem.tsx
import { AuthorBadge } from './AuthorBadge';
import type { Comment } from './graphql';
export function CommentItem({ comment }: { comment: Comment }) {
  return <p>{comment.body} <AuthorBadge author={comment.author} /></p>;
}
```

```graphql
fragment CommentItem_comment on Comment { author { id name } body id }
```

**3. Keep a selection as an id in state** (state, refs and stores are not traced; context is, pattern 9),
and look it up in the current data.

```tsx
// src/TodoPicker.tsx
import { useState } from 'react';
import { startQuery } from './graphql';
export function TodoPicker() {
  const [selectedId, setSelectedId] = useState<string>();
  const todos = startQuery().todos({ limit: 20 });
  const selected = todos.find((todo) => todo.id === selectedId);
  const pick = todos.map((todo) => <button key={todo.id} onClick={() => setSelectedId(todo.id)}>{todo.text}</button>);
  return <div>{pick}<p>{selected ? selected.status : 'Pick a todo'}</p></div>;
}
```

```graphql
query TodoPickerQuery { todos_eae30699: todos(limit: 20) { id status text } }
```

A worked example: the team in [examples/pokedex](examples/pokedex/README.md#read-these-first) is
a list of ids in state; the grid finds membership in its own data, and the team's own query
finds the members whatever the grid shows.

**4. A mutation that shows its result at once, and makes lists refresh.**

```tsx
// src/ToggleButton.tsx
import { startMutation, type Todo } from './graphql';
export function ToggleButton({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const next = todo.status === 'OPEN' ? 'DONE' : 'OPEN';
  const toggle = () => mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, status: next } });
  return <button onClick={toggle}>{next === 'DONE' ? 'Mark done' : 'Mark open'}</button>;
}
```

```graphql
mutation ToggleButton_toggle_toggleTodoMutation($id: ID!) { toggleTodo(id: $id) { id status text } }
```

The result patches every query that shows the todo, and the mutation selects what other
queries read of it (`text`). Lists refresh because the compiler puts every type a query can
return into urql's `additionalTypenames`: after a mutation that returns a `Todo`, every query
that can return a `Todo` refetches (`refetch: false` for none). A mutation that fails
refetches nothing. See [the cache](#the-cache). `optimistic` shows the new status before the
server answers; through a payload wrapper or for a mutation that returns a scalar, and to
add to or remove from lists, see [Optimistic updates](#optimistic-updates).

**5. A Refresh button.**

```tsx
// src/Inbox.tsx
import { refetch, startQuery } from './graphql';
export function Inbox() {
  const query = startQuery();
  const todos = query.todos({ limit: 5 }).map((todo) => <li key={todo.id}>{todo.text}</li>);
  return <div><button onClick={() => refetch(query)}>Refresh</button><ul>{todos}</ul></div>;
}
```

`refetch()` takes what `startQuery()` or `startPages()` returned (a child gets an `onRefresh`
prop), keeps the data on screen and resolves when fresh data is in, or rejects (the data
stays). The fresh data shows in the next render: a variable read before the `await` keeps
its old value. Lists already refresh after a mutation (pattern 4).

**6. Page numbers**: the page is an argument; one page at a time.

```tsx
// src/PagedTodos.tsx
import { startTransition, useState } from 'react';
import { startQuery } from './graphql';
export function PagedTodos() {
  const [page, setPage] = useState(0);
  const todos = startQuery().todos({ limit: 10, offset: page * 10 });
  const next = () => startTransition(() => setPage(page + 1));
  return <div><ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul><button onClick={next}>Next</button></div>;
}
```

```graphql
query PagedTodosQuery($offset: Int) { todos_dcffc55c: todos(limit: 10, offset: $offset) { id text } }
```

`startTransition` keeps the page on screen while the next loads (Preact shows the fallback).

**7. A filtered list loaded page by page, whose rows run a mutation**: a hook owns the
`startPages()` feed and takes the filter; the parent hands each row a callback.

```tsx
// src/useInbox.ts
import { startPages, type Status } from './graphql';
export function useInbox(status: Status | null) {
  return startPages(
    // One more than shown: a next page exists only when the extra item came back.
    (query, offset = 0) => query.todos({ limit: 11, offset, status }),
    (page, offset) => (page.length > 10 ? offset + 10 : undefined),
  );
}

// src/InboxRow.tsx
import type { Todo } from './graphql';
export function InboxRow({ todo, onToggle }: { todo: Todo; onToggle: (todo: Todo) => void }) {
  return <li><input type="checkbox" checked={todo.status === 'DONE'} onChange={() => onToggle(todo)} />{todo.text}</li>;
}

// src/InboxPage.tsx
import { useDeferredValue, useState } from 'react';
import { startMutation, type Status, type Todo } from './graphql';
import { InboxRow } from './InboxRow';
import { useInbox } from './useInbox';
export function InboxPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const feed = useInbox(useDeferredValue(status)); // the old list stays until the new one is in
  const mutation = startMutation();
  const toggle = (todo: Todo) => {
    const next = todo.status === 'DONE' ? 'OPEN' : 'DONE';
    void mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, status: next } });
  };
  const rows = feed.pages.flatMap((page) => page.slice(0, 10)).map((todo) => <InboxRow key={todo.id} todo={todo} onToggle={toggle} />);
  const filter = <button onClick={() => setStatus(status ? null : 'OPEN')}>{status ? 'All' : 'Open only'}</button>;
  const more = (feed.hasMore || feed.error) && <button disabled={feed.loading} onClick={() => (feed.error ? feed.retry() : feed.loadMore())}>{feed.error ? 'Retry' : 'More'}</button>;
  return <div>{filter}<ul>{rows}</ul>{more}</div>;
}
```

```graphql
query useInboxPagesQuery($offset: Int, $status: Status) {
  todos_68520fe4: todos(limit: 11, offset: $offset, status: $status) { id ...InboxRow_todo }
}
fragment InboxRow_todo on Todo { id status text }
mutation InboxPage_toggle_toggleTodoMutation($id: ID!) { toggleTodo(id: $id) { id status text } }
```

Both functions inline: the page from its query and the page parameter (its default is the
first page's), then the next parameter, or `null` or `undefined` when there is none. With `page.length === 10` a list of
exactly 20 shows a "More" that loads nothing: ask for one more, show 10. Cursors:
`(query, after: string | null = null) => query.todoPages({ first: 10, after })`, then
`(page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null)` (see
[Pagination](#pagination)).

| `Pages` | |
|---|---|
| first page | suspends; its error goes to the `QueryBoundary`, and its retry asks again |
| `loadMore()` | sets `loading`; resolves when the page is in or failed (or one before it failed), never rejects; calls while loading share it |
| a page fails | `error` is set, `pages` stay, `hasMore` stays `true`; `error.during` says what the feed was doing, as the request log names it (`page` for `loadMore()`, `poll`, or why the cache or the feed asked a page again); `retry()` does that again (a response with neither data nor errors is a failure too, asked again only then) |
| `error` clears | when `retry()`, `loadMore()` or `refetch(feed)` is called (a `refetch(feed)` that fails rejects instead of setting it) |
| `refetch(feed)` | reloads from the first page while `pages` stay; rejects when a page fails |
| a mutation returns a `Todo` | each page refetches; the list changes once all agree |
| an argument changes | the list starts over from its first page, which suspends; with `keepPrevious`, the pages stay until it is in |

**8. A value every query computes for itself**, read where it is used: no prop on the way down.

```tsx
// src/Avatar.tsx
import { createContext, useContext } from 'react';
import type { User } from './graphql';
export const AvatarSize = createContext(24);
export function Avatar({ user }: { user: User }) {
  return <img src={user.avatar({ size: useContext(AvatarSize) })} alt={user.name} />;
}
```

A query with `Avatar` in it computes `useContext(AvatarSize)` where it starts (`$size`, pattern 9);
also a module const or a signal's `.value`. A prop is still the default: reach for these only
for what is truly global (currency, locale). See [Values every query can compute](#values-every-query-can-compute).

**9. Schema data through context**: a provider, and readers anywhere below it.

```tsx
// src/SessionProvider.tsx
import { createContext, useContext, type ReactNode } from 'react';
import { Avatar } from './Avatar';
import { startQuery, type User } from './graphql';
export const Session = createContext<User | null>(null);
export function SessionProvider({ children }: { children: ReactNode }) {
  return <Session value={startQuery().viewer}>{children}</Session>;
}
export function Me() { // a reader: any module below the provider
  const viewer = useContext(Session);
  return viewer && <Avatar user={viewer} />;
}
```

```graphql
query SessionProviderQuery($size: Int!) { viewer { id ...Avatar_user } }
fragment Avatar_user on User { avatar_659d836a: avatar(size: $size) id name }
```

What any `useContext(Session)`, `use(Session)` or `<Session.Consumer>` in the project reads goes
into the query of every provider. See [Data through context](#data-through-context).

### Costs to know

- A fragment spread on a list item is fetched for every item: a details panel given
  `todos.find(...)` adds its fields to every todo of the list: the object comes out of the
  list, so each item may be the one. When the schema fetches one item by id, pass the id
  instead (`<TodoDetails id={id} />`) and start a query there. `nogql diff` says so when a
  change does it ([What a change costs](#what-a-change-costs)).
- `todo.comments().length` fetches every comment (its id) to count them. Use a count
  field when the schema has one, or a limit: `todo.comments({ first: 10 })`.
- A guard the query cannot compute where it starts (query data, state declared after
  `startQuery()`, a call) is left out: what it covers is fetched whatever it says, for every
  item of the list. `nogql check` notes it (NOGQL1342); see
  [Guards the query keeps, and those it cannot](#guards-the-query-keeps-and-those-it-cannot).

## What a change costs

A small edit can be a large network change, and the code does not show it: the queries are
written from what the code reads. Two things show it. The **operations snapshot**,
`nogql.operations.graphql` next to the config, lists every request the app sends, field by
field, with where each field is read and how many times it is fetched; it is committed, so a
pull request's own diff shows the cost of the change. **`nogql diff`** says the same in words,
the most expensive change first.

A details panel given `todos.find(...)` that starts reading the todo's comments is one line
in the component and this in the snapshot's diff:

```diff
-# ListQuery · query · src/List.tsx › List · id 7a918b8689e8
+# ListQuery · query · src/List.tsx › List · id cf6411874d27
 query ListQuery {
   #@ read at src/List.tsx › List
   todos(limit: 50) {  # list
+    #@ read at src/Details.tsx › Details · from src/List.tsx › List `todos.find((todo) => todo.id === selected)`
+    comments(first: 5) {  # list · per item of todos(limit: 50)
+      #@ read at src/Details.tsx › Details · from src/List.tsx › List `todos.find((todo) => todo.id === selected)`
+      body  # per item of todos(limit: 50) › comments(first: 5)
+      #@ read at src/Details.tsx › Details · from src/List.tsx › List `todos.find((todo) => todo.id === selected)`
+      id  # per item of todos(limit: 50) › comments(first: 5) · key
+    }
     #@ read at src/List.tsx › List
     id  # per item of todos(limit: 50) · key
```

and this in `nogql diff`:

```
$ nogql diff
nogql diff against origin/main (merge base 012345678): 1 operation changed.

ListQuery   src/List.tsx:9
  + comments(first: 5) { body id }   per item of todos(limit: 50)
      read at src/Details.tsx:5 · from src/List.tsx:14 `todos.find((todo) => todo.id === selected)`
      why every item: the object comes out of the list, so each item may be the one. When the schema fetches one item by id, pass the id instead (`<TodoDetails id={id} />`) and start a query there.
  persisted id  7a918b8689e8 → cf6411874d27
```

The way out: the panel takes the id and starts a query of its own, for the one todo it shows.

```tsx
// src/TodoPanel.tsx
import { startQuery } from './graphql';
export function TodoPanel({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo && <p>{todo.text}: {todo.comments({ first: 5 }).map((comment) => comment.body).join(', ')}</p>;
}

// src/TodoChooser.tsx
import { useState } from 'react';
import { startQuery } from './graphql';
import { TodoPanel } from './TodoPanel';
export function TodoChooser() {
  const [selectedId, setSelectedId] = useState<string>();
  const todos = startQuery().todos({ limit: 50 });
  const pick = todos.map((todo) => <button key={todo.id} onClick={() => setSelectedId(todo.id)}>{todo.text}</button>);
  return <div>{pick}{selectedId && <TodoPanel id={selectedId} />}</div>;
}
```

```graphql
query TodoPanelQuery($id: ID!) { todo_ddac779b: todo(id: $id) { comments_6b375b7f: comments(first: 5) { body id } id text } }
query TodoChooserQuery { todos_7c969688: todos(limit: 50) { id text } }
```

With `mutationResults: 'shared'` (the default) a read on one screen changes a mutation's
response and its persisted id; `nogql diff` names the read:

```
Add_addTodoMutation (mutation)   src/Add.tsx:5
  + done   in the response: src/List.tsx:5 reads Todo.done (mutationResults: 'shared')
  persisted id  54dfb0e75906 → abb70a4d1f63
```

The kinds of change, most expensive first (the names `--fail-on` and `--json` use):
`new-operation` (a new request), `list-field` (a field fetched per item of a list, with the
lists and their page size; a `why every item` line when one item was picked out of the list),
`asked` (how often a `startQuery(todo)` is asked changed: `~ asked once per item of todos that
renders Details now (was asked once per Details mounted)`; a new one says it on its `new request`
line), `unconditional` (a field no longer under `@include`), `first-part` (a field that came later,
in a part of the response, now with the first part), `refetch` (a query a mutation now has asked
again, where its result patched it or its call's `refetch` left it alone: what `nogql print
<mutation>` computes), `patch` (a call that now writes a field beside its result, `this mutation
now writes Ticket.commentCount itself; CommentCountQuery is asked again after it`), `field`,
`arguments`, `shared` (a field a read elsewhere puts in a mutation's response), `conditional`,
`later` (a field now in a part of the response, `<Later>`: `~ comments(first: 20) now arrives
later, in part TodoPage_Comments`), `patched`, `left-alone` (a query a call's `refetch: false` or
`refetch: ['Type']` no longer asks), `unpatch` (a call that no longer writes a field),
`removed-field`, `removed-operation`. A changed persisted id is said once per operation.

- **The file.** One per config, a `.graphql` file with comments: every operation as it is
  sent, fragments merged in, sorted by name and fields by name, so one field read is one line
  added, with the `#@` line above it. After a field: `list`, `per item of` the lists it is
  under, why no read selects it (`key`, `for the cache`, `for other queries`, `first page of
  ...`), `later, in part <label>` where a part of the response starts (`<Later>`). Above it: where it is read, for a field under a list where the item came from, and a
  guard the query cannot keep (`fetched whatever "open" says (declared after startQuery())`,
  the NOGQL1342 note's words): why every row pays for a field that looks conditional. A
  mutation ends with what each query does after it, and which a call's `patch` makes asked
  again (`patch writes Query.openCount`, as the request log says).
- **Places, not lines.** The file names a place as the module and the named functions around
  the code, outermost first: `src/TodoItem.tsx › TodoItem`, `src/TodoItem.tsx › TodoItem ›
  onToggle` for a named function inside it (an unnamed callback is its function's place).
  Reads of a field in one place are one entry. A line added above a read changes nothing in
  the file; a read moved to another function changes the lines that name it. `nogql diff`,
  `nogql why` and `nogql print --fields` compile the working tree and give lines. `__typename` and aliases are left out.
  Operations only tests start are left out, as in the manifest; the id shown is the first 12
  characters of the persisted id (the manifest stays the one list of ids). Never edit it.
- **Keeping it current.** `nogql codegen` writes it (it compiles the project, and writes
  nothing while there are errors); the Vite plugin while the dev server or a watch build runs,
  `@nogql/unplugin` in watch mode (Rollup, Rolldown, webpack, Rspack, esbuild), and
  `withNogql()` in `next dev` with webpack. A dev server writes it once saves settle, from the
  modules the save compiled again: the operations made of a changed module are made again, the
  others kept; only the first write, and the one after a schema change or a module with
  errors, checks the whole project. esbuild does not say whether a context watches, so
  `--watch` and `serve` write it from the first rebuild on: after the first save, not at
  start (`nogql codegen` does that). None writes a file that would be the same. `nogql check`
  of the whole project fails when it is stale (NOGQL1340) and names the command. After a
  merge conflict in it, run `nogql codegen`: it never reads the old file.
- **Which projects.** Every project keeps a snapshot once the file is there: `nogql codegen
  --snapshot` writes it the first time (`nogql init` says so), and until then `nogql check`
  notes that command (it does not fail). `snapshot: true` makes a missing file an error
  (NOGQL1341), `snapshot: false` turns it off, `snapshot: 'path/ops.graphql'` puts it
  elsewhere.
- **`nogql diff [--base <ref>]`** compiles the working tree and reads the base's snapshot with
  `git show` (no checkout, no install): where the branch left `origin/HEAD` (its merge base,
  named in the first line), or `--base`. A base without a snapshot: it says so and how to get
  one, exit code 0. `--markdown`: a line per operation with the details folded; `--json`:
  `{ base: { ref, commit, mergeBase }, operations: [{ name, kind, at, status, id?: { before,
  after }, changes: [{ kind, field?, path?, perItemOf?, provenance?, everyItem?, because?,
  before?, after?, query? }] }], counts }`. Exit code 0, unless `--fail-on <kinds>` names a kind
  the diff has (1).

### In every pull request

A GitHub Actions job that puts `nogql diff --markdown` in the job's summary and in one
comment on the pull request, updated on each push. It uses only `gh` and
`$GITHUB_STEP_SUMMARY`, and needs `contents: read` and `pull-requests: write` (a pull request
from a fork gets a read-only token: the summary is written, the comment is not).

```yaml
# .github/workflows/nogql-diff.yml
name: nogql diff
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  diff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # the base branch's history, for the merge base
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - name: nogql diff
        run: |
          npx nogql diff --base "origin/$GITHUB_BASE_REF" --markdown > nogql-diff.md
          cat nogql-diff.md >> "$GITHUB_STEP_SUMMARY"
          { echo '<!-- nogql-diff -->'; cat nogql-diff.md; } > comment.md
          id=$(gh api "repos/$GITHUB_REPOSITORY/issues/$PR/comments" --paginate \
            --jq '.[] | select(.body | startswith("<!-- nogql-diff -->")) | .id' | head -n 1)
          if [ -n "$id" ]; then
            gh api --method PATCH "repos/$GITHUB_REPOSITORY/issues/comments/$id" -F body=@comment.md > /dev/null
          else
            gh pr comment "$PR" --body-file comment.md
          fi
        env:
          GH_TOKEN: ${{ github.token }}
          PR: ${{ github.event.pull_request.number }}
```

`actions/checkout` and `actions/setup-node` are GitHub's own. In a monorepo, run it in the
package that has the config (`working-directory:`). Add `--fail-on new-operation,list-field`
to make those changes fail the check until someone looks.

## Data flows the compiler follows

Schema data can move through your code; the compiler follows it back to the query that fetches it:

- **Reassignments and destructuring:** `let todo = a; todo = b` selects on both. A variable that changes after the query starts can't be used as a query argument.
- **Narrowing:** `node.__typename === 'User'`, a type predicate (`function isUser(x: unknown): x is User`) or an assertion function narrowing an interface or union to one of its types selects through an inline fragment (`... on User { name }`). Narrowing data to a type it cannot be (`isUser(todo)` with a `Todo`, or `Todo & { name: string }`) is an error (NOGQL1085), since the read would select nothing.
- **Computed keys:** `todo[key]` works when `key` is typed as a field name or a union of field names (`'text' | 'done'`). A project helper such as `cell<T, K extends keyof T>(row: T, key: K)` that reads `row[key]` can take the name from its caller. For example, `cell(todo, 'done')` selects `done`. This works for scalar fields without arguments. For a field with arguments or nested data, read the values where their types are known and pass those values to the helper.
- **Copies, rest elements and structural types:** `{ ...todo }`, `const { text, ...rest } = todo`, or a prop typed `{ name: string }` select the fields that are read or that the type names. A copy passed to a function that takes the whole object (`done({ ...todo, text: 'x' })`) selects what it reads on `todo`; a copy that also holds other schema data (`{ ...first, author: second.author }`) is NOGQL1007: pass the data itself, and the rest as a parameter of its own.
- **Return values:** `authorOf(todo).name` selects `author { name }` on the data you passed in. An overloaded function or method is followed into its implementation. A function returning an object (`const { todos } = useData(props)`) works per property, and so does one returning objects it makes around each item with `map` (`todos.map((todo) => ({ todo }))`).
- **Custom hooks with their own query** (pattern 1): what each call of the hook reads is merged into the hook's query, so the fields callers read are fetched by the hook. The same goes for a hook that returns a mutation or subscription result: an event, a reducer's value, or a function that performs the mutation (`return (text: string) => mutation.addTodo({ text })`), alone or in an object; each caller's reads of what it gives are merged into the hook's operation. A caller that reads fields already selected leaves the document (and its persisted id) unchanged; `nogql print` lists each caller's reads as `# merges OpenTodos_useOpenTodos`, and `nogql why` names the caller. A hook may also be called through a `const` (`const useData = useViewer`), a property of a `const` object literal the module does not assign (`hooks.useViewer()`), or either branch of a conditional (`(mine ? useMe : useViewer)()`, which merges into both queries). A hook in a `let` or passed as a prop can't be tracked: call it where it is named and pass what it returns. Field arguments inside such reads must be constants; move dynamic ones into the hook.
- **Render props and callbacks:** a function passed to a project component that calls it with schema data is followed to its reads. With `Row({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void })` calling `onSelect(todo)`, `<Row todo={todo} onSelect={(t) => track(t.status)} />` selects `status` in `Row`'s fragment, merged there rather than sent as a fragment of its own, so a caller that reads fields already selected leaves the document and its id unchanged (`nogql print` shows `# merges List_onSelect_t`, `nogql why` names the caller). Calls as `props.renderItem(item, index)`, `items.map(renderItem)` and `onSelect?.(todo)` work the same way. The function may be written inline, named, wrapped in `useCallback`, or picked by a condition (`a ? f : g`); components that pass the callback on (`<Row onSelect={onSelect} />`, `{...rest}`) are followed, up to 8 of them. When several callers pass a function for the same prop, the fragment selects what any of them reads. What the callee reads from the result (`pick(todos).text`) is selected on what the functions passed return. An exported component that nothing in the project passes a callback to compiles: a caller outside the project gets what its fragment selects, and the development guard throws on a read of anything else. A generic callee (`<T>(props: { items: T[]; renderItem: (item: T) => ... })`) or a library function passes on only what it is given alongside, and a callback typed with some fields (`(todo: Pick<Todo, 'id' | 'status'>) => void`) selects those where it is called. Errors, each with its fix: a callee whose code is out of sight and that is not generic (NOGQL1018), a callee that keeps the callback and calls it later (NOGQL1007, NOGQL1018), a function picked at runtime (`props.handlers[kind]`, NOGQL1055), and a callback that returns data it does not get through its parameters (NOGQL1056). Higher-order components are seen through when they render what they wrap with the props they are given: `memo`, `forwardRef`, a library's wrapper typed with the component's props (`withErrorBoundary(Item)`), and a project wrapper whose returned component renders `<Inner {...props} />` and uses `props` for nothing else. Any other wrapper is an error that says so (NOGQL1007): render the component where the data is passed to it.
- **Context:** a module-level context made with `createContext()` whose value holds schema data: what its readers read is added to the query of every provider (see [Data through context](#data-through-context)). A value every query can compute for itself (a module-level const or signal, a context read) may be a field argument in a fragment (see [Values every query can compute](#values-every-query-can-compute)).
- **Live queries:** what any module reads from `export const todo = api.live(definition, arg)` (its `data` signal, in components, effects, `computed()`, through props of the data or its signal) is added to the definition's operation (see [Queries as signals](#queries-as-signals)).
- **Built-ins that box data again:** `Object.entries`, `Object.values`, `Object.fromEntries`, `structuredClone`, `new Map(...)` and `.get()`, a `new Set(...)` (iterated, spread, `.values()`, `Array.from`), `Object.groupBy` and `Map.groupBy` hand on the data they are given, also inside objects the code makes, at any depth (`Object.entries({ a: { todo } })`, `structuredClone({ list: todos })`, `new Map(todos.map((todo) => [todo.id, { todo }]))`, `Map.groupBy(todos.map((todo) => ({ todo })), (box) => box.todo.author)`), so reads of what they return select on it. So do callbacks that make boxes: `Array.from(todos, (todo) => ({ todo }))`, `todos.flatMap((todo) => [{ todo }])`, and a `reduce` that starts from `[]` or from an object holding data (`todos.reduce((list, todo) => [...list, todo], [] as Todo[])`, `list.concat(todo.author)`), and `let list = []; list = list.concat(todos)`. A generic function of the project that only hands its parameter to one of them (`function uniq<T>(items: T[]) { return new Set(items); }`) is followed per call, like any other. A list field with optional arguments read as a plain property (`query.todos`) is data wherever it is handed, not a function.
- **Lists and collections the code fills:** a `[]`, `{}`, `new Map()`, `new Set()`, `new WeakMap()` or `m.get(key) ?? []` in a binding, filled with `push`, `unshift`, `splice`, `set` (keys and values) or `add`, or by index (`list[i] = todo`, `byId[todo.id] = todo`), selects on what is put in when it is read: taken apart (`const [first, ...rest] = list`), iterated, or returned, also in an object (`return { open, done }` of a hook). Puts through a `const` that names it again (`const out = list; out.push(todo)`), either branch of a conditional (`(todo.done ? done : open).push(todo)`), a list in an object made there (`acc.open.push(todo)` on `{ open: [], done: [] }`), a list of objects (`rows.push({ todo })`), and the lists of a `Map` or record filled by key count too: `m.set(key, [...(m.get(key) ?? []), todo])`, `rec[key] = [...(rec[key] ?? []), todo]`, `(rec[key] ??= []).push(todo)`, `if (!m.has(key)) m.set(key, []); m.get(key)!.push(todo)`, `const list = rec[key] ?? (rec[key] = []); list.push(todo)`, a list in a `const` object returned by a hook (`const lists = { open, done }`), and the accumulator of a `reduce` that starts from `{}` or `[]` (`(acc, todo) => { acc[todo.id] = todo; return acc; }`). Read back with `for…of`, `for…in`, `m.get(id)`, `m.values()`, `Object.values`/`entries` or `Array.from(m, …)`. A list taken out of it and filled is one of its lists, whatever reads them reads what goes in: by key (`const list = m.get(key); if (list) list.push(todo)`, `rec.own.push(todo)`), by iteration (`for (const list of m.values())`, `for (const [key, list] of m)`, `Object.entries(rec)`), in a callback written there (`m.forEach((list) => list.push(todo))`), in a Map of Maps (`m.get(a)!.get(b)!.push(todo)`), or by a function of the module that puts in only what it is given (`addTo(m, key, todo)`). Handed to a function of another module, a function named where its lists are handed out (`m.forEach(fill)`), a function that puts in what it is not given, or kept somewhere else (an object, a closure, a prop, another list), which could put more in, before or after it is filled, it cannot be traced: NOGQL1001 says where it went and what to write. So does a list in a class field or at module level, which keeps data across renders: make it in the function that reads it.
- **Callbacks held in the items of a list:** column definitions (`<Table rows={todos} columns={[{ cell: (todo) => todo.text }]} />`) select what each `cell` reads where the table calls it, written inline or in a `const` the module does not change, also one passed to several tables. A list of another module the code calls the cells of itself (`todoColumns.map((column) => column.cell(todo))`, below) is followed too, when every use of it, and of what is taken from it, in every module of the project is a read: a member read or called, an array method that does not change it (whose callbacks and result are followed in turn), `for…of`, a `const` for it or an item, a copy (`{ ...column }`), a library function, or a function or component of the project that only reads it. Anything else (an assignment through an item however it is reached, `push` however it is called, a `let` for it, a `return` of it) is NOGQL1055 naming the place (a module that loads it with `import()` or `require()` counts as one that changes it). The same holds for an object of functions (`cells.text = other` where it is imported, `Object.assign(cells, ...)`, `cells[key] = other`, through a re-export or `import * as`). Another module's list handed to a generic table (`table(todos, todoColumns)`) is followed the same way: what its cells read is selected on the rows passed with it. A list from out of sight whose items hold such callbacks, an object holding one that comes from state or `any`, or a list some module adds to, is an error (NOGQL1055). Whether a generic type of the project holds data is read off its structure: `Column<Todo>` with `cell: (row: Row) => ReactNode` takes a todo and holds none, while `{ value: Row }` or `get(): Row` holds one (a method of a generic interface returns what the object was made with: reading through it is NOGQL1001).
- **Methods:** a method called with schema data (`base.render(todo)`, `this.draw(todo)`, `pickRenderer(kind).render(todo)`) selects what the method of every class or object of the project the receiver may be reads: the one its own class declares, an override in a subclass in any module, a class or object literal implementing an interface, each implementation of an abstract method. On an instance the compiler follows to where it is made (`new Circle()`, a `const` holding one, what a function of the project returns, `Object.assign(r, { render })`), that one; on anything else (a parameter of a class type, which a caller out of sight may fill; a factory or singleton of another module, a `let`, a field, a hook's value, `map.get(key)`), every class and object of the project of that type, matched as TypeScript matches types, by shape (a class whose methods have the same signatures counts too); a class only test modules (the config's [`tests`](#what-a-test-reads): `*.test.ts`, `*.spec.ts`, `__tests__/`, ...) make counts only for calls in test modules. What such a call returns is what any of them may return. Static methods (`F.format(todo)` with `F: typeof Format`, `this.format(todo)` in an inherited static method), the class a mixin returns and class expressions (`const Done = class extends Base {}`) count as any class does; their methods' fragments are named after the `const` or the mixin that holds the class. Arrow-function fields (`render = (todo: Todo) => ...`, also `static`), `#private` methods and methods named by a symbol (`[render](todo)`) count as methods. A class that keeps what its constructor is given in a field to use later (`new Table(columns).render(todos)`, `new TodoView(todo).title`) is an error saying to hand the data and the functions to one call (`render(rows, columns)`, `title(todo)`). An abstract or interface method nothing of the project implements is an error (NOGQL1007). The same holds for guards and writes: an override that runs a function out of sight widens the guards around the call, also where a function of the project makes the call (`this.each(f)` in a template method, a helper on a shared instance), and one that writes what an argument was computed from is NOGQL1004.
- **Components picked at run time:** `<Widget todo={todo} />` with `Widget` a `const` or `let` picked by a conditional, an object or list of the project (`widgets[kind]`), a prop, a function of the project that returns one or returns what it is given (`passOn(DoneWidget)`, also of another module), or `memo()`/`forwardRef()` of one selects what every component it may be reads. A tag the compiler cannot follow to the components of the project (a computed destructuring) is NOGQL1055, naming it.
- **Components loaded lazily:** a component made with `lazy()` (React, `preact/compat`) or `next/dynamic` selects in the query that renders it what it would select imported: the document is the one a static import gives, and the code still loads later (`lazy` never makes a field `@defer`). The loader is read when it is written in the call or in a `const` (of the module or imported): `() => import('./Details')` (the default export), `.then((m) => m.Details)`, `.then(({ Details }) => Details)`, `.then((m) => ({ default: m.Details }))`, `async () => (await import('./Details')).Details`, `async () => ({ default: (await import('./Details')).Details })`, and `dynamic({ loader })`. `memo()` and `forwardRef()` around or inside it, fragment arguments and conditions work as for a component imported; `nogql why` names the hop (`through lazy(() => import('./Details'))`), and a change to the module loaded compiles the parent again. `ssr: false` and `loading` change nothing: the fields are fetched by the query on the server all the same. A loader the compiler cannot read (a path in a variable or a template, a loader handed in as a prop or argument, a module outside the project) is NOGQL1055: write the loader in place with the path written out, or pass the component an id and start its own query there.
- **Named render functions** (`todos.map(renderRow)`, `const renderRow = (todo) => ...`) are followed like ones written in place, fragment arguments included.
- **Plain data next to schema data:** `<FilterChoices {...view} />` with a plain object, a query root or a feed in a hook's dependency list (`useMemo(..., [todos])`), and fixtures in tests (see [Testing](#testing)) select nothing.
- **Data handed to code out of sight** (a declared function without a body, a component held in a variable) is checked against the type it declares: a loosely typed place (`unknown`, a type parameter) selects nothing, a structural type selects the fields it names, and a schema type is an error (NOGQL1007), since whatever that code reads would not be fetched.

Values that live across renders (`useState`, `useRef`, store hooks) are not traced: they may hold data of a query that has changed since. Keep the id and look the object up in the current data (pattern 3). Context is followed; state and refs are not.

A column registry: columns as objects with a function that renders a cell, in a module of their own.

```tsx
// src/columns.tsx
import type { ReactNode } from 'react';
import type { Todo } from './graphql';
export interface Column<Row> { title: string; cell: (row: Row) => ReactNode }
export const todoColumns: Column<Todo>[] = [
  { title: 'Todo', cell: (todo) => todo.text },
  { title: 'Author', cell: (todo) => todo.author.name },
];

// src/TodoTable.tsx
import { todoColumns } from './columns';
import { startQuery } from './graphql';
export function TodoTable() {
  return (
    <table><tbody>
      {startQuery().todos({ limit: 20 }).map((todo) => (
        <tr key={todo.id}>{todoColumns.map((column) => <td key={column.title}>{column.cell(todo)}</td>)}</tr>
      ))}
    </tbody></table>
  );
}
```

```graphql
query TodoTableQuery { todos_eae30699: todos(limit: 20) { author { id name } id text } }
```

What every `cell` of the list reads is selected where a cell is called with a todo: the list
may be in another module, iterated with an array method or `for...of`, as long as it is a
`const` holding a list written out that no module adds to (`todoColumns.push(...)`,
`todoColumns[0].cell = ...` anywhere in the project is NOGQL1055 at the read, naming that place). A generic
table component (`<Table rows={todos} columns={todoColumns} />`, `table(todos, todoColumns)`)
follows the columns it is handed, written in the module that renders it or a registry of
another module that no module writes to, on the rows handed with them.

However the call reaches a function of such a list or object, what every function it may run
reads is selected: destructured (`({ cell }) => cell(todo)`), named (`const render = column.cell`),
by index (`todoColumns[i].cell(todo)`) or computed key (`cells[key](todo)`: each property `key` may
name), through `Object.values`/`Object.entries`, `filter`, `slice`, `find`, a spread into another
list, mapped out (`todoColumns.map((column) => column.cell)`), or handed to a function of the
project that calls it. A call with data of a function the compiler cannot follow to every
function it may be is NOGQL1055, never a call of the first one: a function a call returns, one a
`Map` holds, `.call`/`.apply`, a callback a function of the project calls with the items.

### Assumptions

What the compiler cannot see, it assumes. Code that breaks these assumptions compiles, but may fetch with stale arguments or skip a conditional field:

- **Arguments and guards are stable and free of effects.** A field's arguments and the conditions a read depends on (`if`, `?:`, `&&`, `||`, `??`) are evaluated once more where the query starts. They are assumed to have the same value there as at the read, and evaluating them is assumed to change nothing. Property reads are assumed to be plain: no getters that return something different each time, and no proxies. Components and hooks must be pure while they render anyway, so code that changes props, state or module data between `startQuery()` and a read is already broken; objects made during the render are the ones to change.
- **The compiler rejects the writes it can see land on an argument.** A write between the start of the query and the read is an error (NOGQL1004, at the write) when it lands on the value an argument reads, on a property on the way to it (`p.opts = x` for `p.opts.size`) or inside it (`p.filter.done = true` for `filter: p.filter`), and the compiler can tell it is that object: the binding itself; a `const`, a `let` never assigned again, or a destructured name for it; a member of a literal or of a spread copy that holds it; what a project function returns of its parameter, `Object.assign` or `Object.freeze` of their target, `list.sort()` of the list, `list.at(0)`; an element in `for...of` or in an array method's callback; and a project function, method, getter, setter or constructor that writes its parameter, `this` or a module-level object. A write is an assignment, `++`, `delete`, a destructuring assignment, `Object.assign`, `Object.defineProperty`, `Reflect.set`, or a method such as `push` (a list's `length` and its elements change each other). A write after the read, or in a block that returns or throws before it, or that `break`s out of a block, loop or `switch` that holds the read (and of every loop around it), does not count, nor one on a branch the read is not on (the other side of an `if` or a `?:`), in a `finally` whose `try` returns, or on an element at an index the compiler cannot name (`rows[i]`, an array method's callback) when the read is of one element; assigning a function (`el.onclick = () => ...`) does not run it. Writes before the query starts are done by then. Everything else compiles and is left to the argument check: a `let` assigned another object on some ways only, an object kept in a container or a closure, a generator, a proxy, a bound function, a callback a helper calls, a getter or setter reached through brackets, a constructor that returns what it is given, two parameters that are one object.
- **The argument check is on in development and in tests.** It is the guarantee for what the compiler cannot see: the compiled read computes each argument again where you wrote it and throws when it differs from what the query was started with. Vitest with `@nogql/vite-plugin` has it (Vitest runs a Vite dev server, where `verify` defaults to on). With another runner, or a test of compiled output, compile with `verify: true`: `nogql({ verify: true })` for the Vite plugin and `@nogql/unplugin`, `nogql transform --verify`, `compiler.transform(file, code, { verify: true })`. Keep `NODE_ENV` other than `production` there and leave the runtime guard on. Variables are compared as they are sent, as JSON, copied when the request is made (each page of a feed with its own); a `File` or `Blob` of a multipart upload compares by its name, type, size and last change. When a cache hands out one object at two places of a response (a normalized cache does, for the same entity), the check cannot tell which place a read came through: it passes when the arguments are those of either place.

  ```ts fragment
  // vitest.config.ts
  import nogql from '@nogql/vite-plugin';
  import { defineConfig } from 'vitest/config';

  export default defineConfig({ plugins: [nogql({ verify: true })], test: { environment: 'jsdom' } });
  ```

- **A guard any write may change is widened.** A condition that would become `@include` is not trusted when anything between the start and the read may write what it tests (a property of the same name, on an object the compiler cannot prove is another, including a list's `length` for an element test): the field is fetched whatever the condition is, so it is never missing. The rule for calls: **a call widens the guards around it when it runs, or is handed, a function whose code is not in the project — or a value that could hold one.** So `items.forEach(f)`, `new Promise(f)`, `useMemo(f, [])`, `useState(f)`, `JSON.parse(text, f)` or a library's `ext.iter(f)` widen when `f` comes from a prop, a parameter, a `let` or object property something reassigns (an object's, in any module, or through `import()`), or anything else whose code the compiler cannot follow to every function it may be, while the same calls with a callback written there or a project function by name do not. A value that could hold one counts the same: an object or list handed to a library (`lib.each({ onItem: f })`, `lib.all([g, f])`, `new Lib({ render: f })`), an instance of a project class whose method runs one (`lib.adopt(new Runner(f))`), and a getter or setter `Object.defineProperty` puts on an object (`{ get: f }`), wherever its properties are read after. So does a call the compiler cannot see into (a bound function, one held in a prop or made by another call, `f.call()` of one, `new` of a class held in a variable or only declared, a tagged template, a `for...of`, a spread, array destructuring, `yield*` or a built-in that iterates (`Array.from`, `new Set`, `new Map`, `Promise.all`, `Object.fromEntries`) of an iterator made elsewhere, such as a generator, a getter or setter that makes one; code the language runs for an object it converts to a primitive, `+v`, `` `${v}` ``, `v == 1`, `v + ''`, `v < 1`, `o[v]`, `String(v)`, `JSON.stringify(v)`, unless `v` is a primitive by type, a literal written there, or an object of a type the language declares such as a `Date`; `await` of a thenable that is no `Promise`; `instanceof` of a class with a static `Symbol.hasInstance` or one held in a variable; a decorator, a `using` declaration), and a project function or constructor that makes one, however deep (a helper that runs the callback it is given, unless the callback is one the compiler sees), unless the condition reads only locals that never left the function: an object literal never handed on, with every object on the way to what is read made in it too (`local.settings.on` with `local = { settings }` counts as `settings`) and no getter; and a library function handed what the condition reads, at that place or in a project function it calls (a helper that hands its parameter to a library widens where it is passed what the condition reads, not where it is passed another object). Calling a hook, a built-in of the language or a project function that calls nothing out of sight does not widen when it is handed no such function (nor a hook or built-in that keeps the function for later, `useEffect`, `useCallback`, `setTimeout`, `then`, `list.push(f)`), nor a project constructor that runs a callback written there, nor rendering JSX: a component runs after the render that made the element, and a handler or an effect after that, whether it writes what the condition reads or calls. That costs a little over-fetching and is never an error.
- **A signal written after rendering starts the query again.** Setting a signal's `.value` (`@preact/signals`) in a function handed to an event handler, an effect or `useCallback` is not a write between the start and the read: it re-renders, and the query starts again with the new value. Any other write of a signal counts like the writes above.
- **A context reads the same where the query starts.** A fragment's `useContext(Ctx)` argument is computed again where the query starts; a provider of `Ctx` between the two gives the read another value. The compiler rejects the providers it sees on the way, also in a function or component the element is handed to, or a method an interface call may run (NOGQL1137); the development check catches the rest at the read, naming the context.
- **Code out of sight does not change what it is given.** A function whose body the compiler cannot see (a library, a declaration) is assumed not to write the objects it is given, apart from the built-ins above and `Map` and `Set` methods (which change `size`); a function handed to it may run at any time. When it does write an argument's value, the argument check throws at the read.
- **An argument that can throw stays where it is guarded.** A value that may throw (`a / b` on bigints, `key in object`) is evaluated at the start only under the guards of its read; when the guards themselves cannot be evaluated there (a loop, a `try`, a `return` before the read), it is an error (NOGQL1015).
- **A lazy component is the module its loader names.** `lazy(() => import('./Details'))` and `dynamic(...)` are compiled as if `./Details` were imported: its reads are selected by the query that renders it, before its code arrives. A bundler alias or a loader swapped at run time that loads another module is not seen; with `ssr: false` the server still fetches the fields, and the component reads them once it loads.

### Guards the query keeps, and those it cannot

A query is sent before the component that starts it renders. A guard it can compute there becomes
`@include`: what it covers is fetched only while it holds, and the whole query is asked again when it
changes. A guard it cannot compute is left out, and what it covers is fetched whatever it says. The
code works either way; what changes is what is fetched, for every item of a list the guard is in.

| The guard | Example | What is fetched | Said in `check` |
|---|---|---|---|
| A prop | `{detailed && <Details todo={todo} />}` | `@include`: only while it holds | — |
| State declared before `startQuery()` | `const [open] = useState(false); const q = startQuery();` | `@include`; the query is asked again when it flips | — |
| State declared after `startQuery()` | `const q = startQuery(); const [open] = useState(false);` | whatever it says | note NOGQL1342, with the line it is declared on and what moving it does |
| A call | `{isAdmin() && <Admin todo={todo} />}` | whatever it says | note NOGQL1342, with `const ok = isAdmin();` before `startQuery()` when the call could move there (around a root field: warning NOGQL1101) |
| Query data | `{todo.done && <Details todo={todo} />}`, `selected === todo.id`, `if (...) ... else if (...)` | whatever it says, for every item | note NOGQL1342 |
| A child's own state, or its prop given query data | `open` in `Details`; `<Toggled detailed={todo.done} />` | whatever it says | note NOGQL1342, at the value passed for a prop |
| Around a hook or function given the data | `todo.done ? summary(todo) : null` | whatever it says | note NOGQL1342 |
| Around a list, or a field with arguments | `{open && todo.comments({ first: 3 }).map(...)}` | whatever it says | note NOGQL1342 |
| A `switch` case or `default` | `switch (todo.status) { case 'new': return <Details todo={todo} />; }` | whatever it says (a switch on a prop too: an `if` or `?:` on it is `@include`) | note NOGQL1342 |
| A `.filter` before a `.map` | `todos.filter((t) => t.done).map((t) => <Details todo={t} />)` | for every item | note NOGQL1342 |
| Around one field | `{todo.done && <s>{todo.text}</s>}` | whatever it says | — |
| Whether an object is there | `{todo && <Details todo={todo} />}` | nothing to keep: no object, no fields | — |
| One of several places of the same part, another with no guard | `{todo.done && <Details todo={todo} />}<Details todo={todo} />` | the other place fetches it anyway: the guard saves nothing | — |
| A type check, a module constant | `isUser(result) ? <Person value={result} /> : null`, `SETTINGS.detailed && ...` | the type check is `... on User`; a constant is the same in every query | — |

Every guard that is left out, noted or not, is said where its fields are asked about: `nogql print
--fields` names it on every field it covers (`ignoredGuard`, with its place, why, the element or call
it is around, the value passed for a fragment's prop and the list it is in), the summary of `nogql
print` lists each one with its field count, and `nogql why` says it on a read it covers ("fetched for
every item of todos whatever "todo.done" says (query data, src/List.tsx:14)") and on the guard itself
(`nogql why src/List.tsx:14:13`: the fields it does not decide). A dev server (Vite, Next) and the
unplugin's watch modes (webpack `--watch`, Rollup and Rolldown `watch`, an esbuild context) print a
note once, on the save that brings it; a one-off build prints none. The note names three ways to write it: compute the
guard before `startQuery()`; have the part read its object again by its key, `const more =
startQuery(todo)` in the component (a request of its own, sent only where it is shown: [The same
object again, by its key](#the-same-object-again-by-its-key)), or the config line its type needs
for that (`refetch: { Board: 'board' }`); or keep it with `// nogql-ignore NOGQL1342` on the line
before (or `diagnostics: { NOGQL1342: 'off' }` in the config for the whole project). A component
given only its object's key fields is not noted: it fetches nothing the guard would save.

A computed key is the same kind of cost: `todo[k]` with `k: keyof Todo` selects every field the key
can name, a list or an object whole (NOGQL1343, a warning). Type the key as the fields it reads.

## Mutations and subscriptions

```tsx
// src/AddTodo.tsx
import { startMutation } from './graphql';

export function AddTodo() {
  const mutation = startMutation(); // while rendering; returns a stable executor

  async function onSubmit(text: string) {
    const todo = await mutation.addTodo({ text: text.trim() });
    console.log(todo.id, todo.text); // reads after the await select fields
  }
  // ...
}

// src/Feed.tsx
import { startSubscription } from './graphql';

export function Feed({ listId }: { listId: string }) {
  const subscription = startSubscription();
  // The latest event, `undefined` until the first one arrives.
  const latest = subscription.todoAdded({ listId });
  // Or fold events into a value; reads inside the reducer select fields too.
  const texts = subscription.todoAdded({ listId }, (all: string[] = [], todo) => [...all, todo.text]);
  // Options always come last.
  const paused = subscription.todoAdded({ listId }, { pause: !listId });
  // ...
}
```

compiles the first call to

```graphql
mutation AddTodo_onSubmit_addTodoMutation($text: String!) {
  addTodo(text: $text) {
    __typename
    id
    status
    text
  }
}
```

(`status` is not read here: another query of the project reads it on `Todo`, so the
result patches it there too, see [the cache](#the-cache).)

- The generated module has `startMutation()` / `startSubscription()` when the schema
  has those root types. They return `$Mutation` / `$Subscription` executors, and any
  call of a field on a value of that type compiles, so an executor can be passed
  around as a prop. Call fields directly: `const add = mutation.addTodo` is an error.
- Argument values are evaluated where they are written, once, when the call runs,
  so anything goes (`text.trim()`); literals are inlined as usual. An arguments
  object the compiler cannot see into (`mutation.addTodo(input)`) is sent as the
  variables as it is.
- Fields with arguments read from the result (`todo.comments({ first })`) are part of
  the same request, so their values must be known when the call is made: values
  declared before it, without function calls. A value that comes from the result
  itself needs a follow-up query.
- Passing the result, an event or a reducer's value into a component spreads its
  fragment, like query data. `@include` is not used: these operations start when they
  are called.
- A hook can return the result, an event, a reducer's value or a function that calls
  the mutation (`return (text: string) => mutation.addTodo({ text })`); what its callers
  read from them is selected by the hook's operation (see [Data flows](#data-flows-the-compiler-follows)).
- Subscriptions follow the rules of hooks, return `undefined` until an event for the
  current variables arrives (never one from earlier variables), and throw errors
  while rendering, for an error boundary.

### What a mutation call takes and returns

`mutation.addTodo(args, options?)`:

| | |
| --- | --- |
| `args` | The field's arguments; evaluated once, when the call runs |
| `options.optimistic` | The values to show while it runs ([Optimistic updates](#optimistic-updates)) |
| `options.remove` | Objects to hide from every list while it runs ([Lists](#lists-remove-and-insert)) |
| `options.insert` | `{ into, value, at }`: an object to show in a list while it runs ([Lists](#lists-remove-and-insert)) |
| `options.refetch` | `false`, or the types whose queries refetch when it succeeds, instead of those in its result ([the cache](#the-cache)) |
| `options.context` | urql's operation context for this request (`fetchOptions`, `url`, `additionalTypenames`, ...) |
| resolves to | The root field's value (`addTodo`'s `Todo`): what the code reads from it is selected |
| rejects with | urql's `CombinedError`: a network error, GraphQL errors (also with partial data), or a response with neither data nor errors (`{ "data": null }`; `{ "data": { "field": null } }` is an answer); an `optimistic` value is taken back first |

A field without arguments takes only the options: `mutation.markAllRead({ optimistic })`,
not `markAllRead({}, { optimistic })`, which the runtime would read as empty options.
`nogql check` reports a call that does not have its values where they go (NOGQL1032, with
the call written as it should be): more values than the arguments and one options object,
options written into the arguments (`toggleTodo({ id, optimistic })`), an option the runtime
does not have (`refetchQueries`, a misspelled `optimistc`, or arguments given to a field
that has none), or spread arguments. The generated types catch most of these first; the
check catches them where types are loose, and in plain JavaScript.

Calling it starts the request; nothing suspends and nothing re-renders for it. Show that
it runs with React's `useTransition` or `useActionState`, which keep `pending` true until
the async function settles:

```tsx
// src/AddButton.tsx
import { useState, useTransition } from 'react';
import { startMutation } from './graphql';

export function AddButton({ text }: { text: string }) {
  const mutation = startMutation();
  const [pending, startTransition] = useTransition();
  const [failure, setFailure] = useState<string>();
  const add = () =>
    startTransition(async () => {
      try {
        await mutation.addTodo({ text });
        setFailure(undefined);
      } catch (error) {
        setFailure((error as Error).message);
      }
    });
  return <button disabled={pending} onClick={add} title={failure}>{pending ? 'Adding…' : failure ? 'Retry' : 'Add'}</button>;
}

// src/AddForm.tsx
import { useActionState } from 'react';
import { startMutation } from './graphql';

export function AddForm() {
  const mutation = startMutation();
  const [error, submit, pending] = useActionState(async (_: string | null, form: FormData) => {
    try {
      await mutation.addTodo({ text: String(form.get('text')) });
      return null;
    } catch (failure) {
      return (failure as Error).message;
    }
  }, null);
  return <form action={submit}><input name="text" /><button disabled={pending}>Add</button>{error && <p>{error}</p>}</form>;
}
```

Preact has neither: use `useAction` (below), which gives the pending state and the error
in React and Preact alike.

### Pending state: `useAction`

```tsx
// src/SaveTodo.tsx
import { startMutation, useAction } from './graphql';

export function SaveTodo({ text }: { text: string }) {
  const mutation = startMutation();
  const [save, saving, error] = useAction(async (value: string) => (await mutation.addTodo({ text: value })).id);
  return (
    <p>
      <button disabled={saving} onClick={() => save(text)}>{saving ? 'Saving…' : 'Save'}</button>
      {error && <span role="alert">{error.message}</span>}
    </p>
  );
}
```

`useAction(fn)` returns `[run, pending, error]`: `run` calls `fn` and never rejects. It
resolves to what `fn` returns, or to `undefined` when it throws, and then `error` holds what
it threw (cleared by the next call): an `Error`, or one made of anything else thrown, with the
value as its `cause`. `pending` is `true` while a call runs. `run` is the
same function on every render, and calls the `fn` of the last render. The compiler follows
it: what `fn` reads of a mutation's result, and what the caller reads of `await run(...)`,
is selected, as when the mutation is called directly; so is a member of the result `fn` returns
(`async (text) => (await mutation.addTodo({ text })).author`, or `.then((todo) => todo.author)`):
read off the call itself, `mutation.addTodo(...).author` is the promise's, undefined (NOGQL1350). `fn` may take schema data
(`useAction((todo: Todo) => ...)`): what it reads of it is selected where `run` is called
with it, `toggle(todo)`, or where a child calls `run` handed to it as a callback prop.
`run` is followed destructured in place (`const [run] = useAction(fn)`), from the tuple kept
whole (`action[0](todo)`, `const [run] = action`), and from a hook of the project that
returns it alone, in an object (`return { run, pending }`), in a tuple, or returns the
`useAction(fn)` call itself, also one of several (`return byText ? rename : remove`, an
early `return` of another, `own ?? fallback` with what its caller passes for `own`), and
from a context whose providers put it in their value (`<Remove value={remove}>`, an object of
several, `useMemo(() => ({ remove, rename }), deps)`, in any module), read with
`useContext`: what each may run reads is selected. A hook that returns one of two values of schema data is
read the same way: callers select on both, and fields of its own query under a condition
it can compute get `@include`. One that returns one of two of its parameters
(`usePick(a, b, flag)` returning `flag ? a : b`) has what its caller reads selected on both
`a` and `b` without `@include`: both are fetched, whichever it returns. Called with schema data through anything else (a ref,
`useMemo`), it is a compile error that says to destructure `run` where `useAction` is
called, or to pass the id.

### Optimistic updates

`optimistic` is what to show while the mutation runs. Its shape follows what the
mutation returns: the object itself, a payload wrapper around it, or a scalar.

What a value may be, in one place (`optimistic`, `insert.value` and everything inside them):

| Written as | Where | Checked |
| --- | --- | --- |
| an object literal, `{ id: todo.id, done: true }` | everywhere | each field against the type; key fields (`id`) present |
| a condition between those, `c ? { ... } : { ... }`, `c ? { ... } : null`, `c && { ... }`, `a ?? b` | everywhere | each arm alone; the fields of all arms are selected |
| `null` | a nested object; an arm | clears the object, or shows nothing for the whole value |
| a list: `[]`, `[{ ... }, { ... }]`, `xs.map((x) => ({ ... }))` (`flatMap`, after `filter`) | a scalar result's typed patch; a list field of an inserted value | each item like an object literal; an empty list is nothing |
| a list of objects written from the list itself, `todo.labels.filter((label) => label.id !== id)`, `.slice(...)`, `.toSorted(...)`, `.toReversed()`, `[...todo.labels].sort(...)` | a list field of a patched object | references to objects already in the list: each query shows it from its own objects, found by their key fields (one that lacks one of them shows its list until the mutation returns); a `null` item keeps its place; items without key fields cannot be found, so such a list is an error (NOGQL1074) |
| query data, `author: query.viewer` | a nested object of an inserted value | its own query selects what the list's items read of it, not under a condition (`show && viewer.name` selects it only when `show` is); data a component receives is checked against the component's own reads of it, which every query that renders it selects |

Not taken: a variable, a spread, a function that builds the object (`xs.map(toPatch)`), a list
field of a patched object written any other way (NOGQL1074: a new object in it is an insert), a field with arguments in a patch (NOGQL1073; an inserted
value writes it once). An insert shows at once when its `value` has the key fields and every
field the items of the list `into` names read, in any query or feed of the project (`null` or
`[]` for what it has none of yet); one that lacks a field is NOGQL1129 naming the component
that reads it. Other lists of the same type show it where it has every field their items read.

```tsx
// src/TodoRow.tsx
import { startMutation, type Todo } from './graphql';

export function TodoRow({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const done = todo.status === 'DONE';
  // toggleTodo returns the Todo: the value is the object, with its id.
  const toggle = () =>
    mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, status: done ? 'OPEN' : 'DONE' } });
  // renameTodo returns { todo, userErrors }: the value is the path to the todo inside it.
  const rename = (text: string) => mutation.renameTodo({ id: todo.id, text }, { optimistic: { todo: { id: todo.id, text } } });
  // archiveTodo returns a Boolean: the value names the object it changes, with its type.
  const archive = () => mutation.archiveTodo({ id: todo.id }, { optimistic: { __typename: 'Todo', id: todo.id, status: 'DONE' } });
  return (
    <span>
      <input type="checkbox" checked={done} onChange={toggle} /> {todo.text}{' '}
      <button onClick={() => rename(todo.text.toUpperCase())}>Shout</button> <button onClick={archive}>Archive</button>
    </span>
  );
}
```

```graphql
mutation TodoRow_toggle_toggleTodoMutation($id: ID!) {
  toggleTodo(id: $id) {
    __typename
    id
    status
    text
  }
}
```

- **The object it returns**: the value has its key fields (`id`, the `keyFields`
  config) and the fields that change. Every query and page that has that object shows
  it at once; only components whose data changes re-render. Nested objects work the
  same way, each with its own `id`; one written where a query has `null` (assigning an
  author) shows there when it has every field that query selects on it, and the query
  keeps its `null` until the mutation returns otherwise.
- **A payload wrapper** (an object without key fields, `RenamePayload { todo, userErrors }`)
  is the path to the objects inside it: `{ todo: { id, text } }`. The server's answer
  confirms the object by its key: when its `todo` is `null` (validation failed) or a
  different object, the patch is taken back, and the caller reads `userErrors` from
  what the call resolves to. Overlapping edits of other mutations stay.
- **A scalar** (`archiveTodo: Boolean!`) cannot carry a patch: the value names the objects
  it changes, each with `__typename` and its key fields (`[{ ... }, { ... }]` for more
  than one), as [`patch`](#objects-the-result-does-not-return-patch) does beside any mutation. Many at once: map a list to one literal,
  `unread.map((n) => ({ __typename: 'Notification' as const, id: n.id, read: true }))`
  (after `filter(...)` too, or `flatMap`); the callback's literal is checked as the shape of
  every object, however many the list has at run time. An empty list changes nothing; an
  object named twice shows each field's last value. A callback the compiler cannot see the
  literal of (`unread.map(markRead)`) is NOGQL1125. When the mutation succeeds, the queries the patch matched refetch, and the
  patch stays until each has data from after the mutation; when it fails it is taken
  back. Without `optimistic`, `remove` or `refetch`, a mutation that returns a scalar
  changes nothing on screen and refetches nothing; in development it says so once per
  call site.
- Every field written in it is selected, so the server's answer replaces each one. When
  the mutation fails, the value is taken back and the call rejects; nothing is
  refetched unless the failure came with partial data ([the cache](#the-cache)), so call
  `refetch(query)` if the failure may have changed something on the server. When it
  succeeds, the server's values stay on screen until each query has data from after the
  mutation, or data that agrees with it and no older request still on its way: a
  refetch that answers with data from before the mutation does not flash the old value
  back, and a query that has nothing newer coming is asked for once more. A first load
  whose request went out before the mutation returned keeps to this too, in components
  (`startQuery()`, a definition, a feed's first page), `api.live()`, `api.watch()` and
  `api.fetch()`: the data they show or resolve with is never older than the mutation's
  result (a component's first load and `api.fetch()` ask once more when it would be,
  reason `stale`, cause `patch`; `api.fetch()` takes instead the answer of a request of the
  same data sent after the patch that is on its way, such as the mutation's refetch).
- Data kept on screen while something else loads (`keepPrevious`, a live query's data
  while new variables load, the data a failed refresh kept) is the server's data with the
  values pending now, in components, `api.live()` and `api.watch()` alike: a value taken back leaves it
  at once, and a confirmed value or a subscription event's shows in it.
- Mutations that overlap stack: the later one wins a field, and each is taken back or
  confirmed on its own. A later one that succeeded keeps covering an earlier one still
  running. Once all of them have answered, what shows is the server's last word and no
  value of theirs stays over it. A result is the server's state when it answered, so of
  two results for one field the one that arrived last shows. A request from after both
  (the refetch) then says what the server holds, whichever order it ran them in. With
  `refetch: false` nothing does: the result that arrived last stays, as one mutation's
  would (urql's document cache keeps it over its data while the query is on screen;
  Graphcache has it).
- In a `startPages()` feed it changes what the pages show, not which pages are loaded:
  the second callback reads the server's data. A feed that holds a page's new data back
  (the pages before it are still on their way) keeps the values on the list it shows
  until it shows the new data. With `keepPrevious`, the previous arguments' data keeps
  them while the new arguments load, and so does the new arguments' data when its
  request went out before the mutation returned, until it is asked for again. A list kept
  on screen (`keepPrevious`, a refresh, pages that overlap) is always the server's pages
  with the changes pending now: a `remove` or `insert` that fails leaves it there too, and
  a confirmed `insert` shows the server's object in place of the temporary one.
- Write it as an object literal in the call, with the fields one by one: the compiler
  has to see them. A value that depends on a condition is written as one, between
  literals: `done ? { id, done: false } : { id, done: true }`, `c ? { ... } : null`,
  `c && { ... }` or `a ?? b`, for the whole value, a nested object
  (`assignee: member ? { id: member.id, name: member.name } : null`), an item of a typed
  patch's list, an inserted value or a part of one. Each arm is checked alone, as if it
  were the only one, and the mutation selects the fields of all of them; while it runs,
  the arm the call has shows. An arm that is nothing (`null`, or the falsy left of `&&`)
  shows nothing for the whole value, clears a nested object, and is an error for an item
  of an inserted list (filter the list first). The options around it are read the same way: options in a variable,
  spread or under a computed name are an error when their type allows `optimistic`,
  `patch`, `remove` or `insert`, one NOGQL1070 naming each (spreading `{ context }` is fine; a
  computed name typed as exactly one name, `const key = 'remove'`, is that name). The
  generated module types it
  per mutation (key fields required, the rest optional), so most mistakes are type
  errors first; NOGQL1070 to NOGQL1075 and NOGQL1125 to NOGQL1129 explain the rest. An
  interface or union result needs `__typename: 'Todo'`, a string literal.
- Fields with arguments cannot be set. A list of scalars (`tags: ['urgent']`) is a value
  like any other and is replaced whole; lists of objects change with `remove` and
  `insert`, below.
- Nothing to install: no exchange, any urql cache (Graphcache's own `optimistic` config
  keeps working). Without a running optimistic mutation, queries hand out urql's data
  as it is. In development, a value that matched nothing on screen logs a warning,
  usually a wrong `id` or a typo in a field.

#### Objects the result does not return: `patch`

A count on the viewer, a total on the root: the mutation changes them, its result does not
return them. `patch` writes them, beside any mutation and beside `optimistic`, `insert` and
`remove`.

```tsx
// src/DoneButton.tsx
import { startMutation, startQuery, type Todo } from './graphql';

export function DoneButton({ todo }: { todo: Todo }) {
  const query = startQuery();
  const mutation = startMutation();
  const done = () =>
    mutation.toggleTodo(
      { id: todo.id },
      {
        optimistic: { id: todo.id, status: 'DONE' },
        // toggleTodo returns the todo: the viewer's count and the root's are not in it.
        patch: [
          { __typename: 'User', id: query.viewer.id, todoCount: query.viewer.todoCount - 1 },
          { __typename: 'Query', openCount: query.openCount - 1 },
        ],
      },
    );
  return (
    <button disabled={todo.status === 'DONE'} onClick={done}>
      Done ({query.openCount} open, {query.viewer.todoCount} yours)
    </button>
  );
}
```

```text
$ nogql print DoneButton_done_toggleTodoMutation
...
# after toggleTodo, with urql's document cache (mounted queries):
#   TodoLinesQuery: asked again: list of Todo
#   (1 other query holds none of its types: never asked again)
# patch of toggleTodo: shown while it runs, taken back if it fails; on success the queries that show a field it writes are asked again
#   User.todoCount: read by DoneButtonQuery
#   Query.openCount: read by DoneButtonQuery
```

- Each object has `__typename` and its key fields; `{ __typename: 'Query', openCount }`
  writes a field of the root, which has none (fields without arguments that hold a
  scalar; an object a root field returns is patched by its own type and key, NOGQL1075).
  One object or a list of them, written like an optimistic value (the table above): the
  compiler checks each field against its type, and the generated module types it, so a
  wrong field or value is a type error.
- It shows while the mutation runs, in every mounted query and page that has the object,
  and is taken back when the mutation fails. When it succeeds, each query that shows a
  field it wrote is asked again, unless the result carries that field (selected for
  another query: it says what the server holds), and the written value stays until that
  query has data from after the mutation. The request log names why:
  `cause.rule: 'patch writes Query.openCount'`. `nogql print <mutation>` lists the queries
  each field reaches; a field no query reads is "read by no query" there, and in
  development the call warns that the patch matched nothing on screen.
- With `refetch: false` nothing is asked: the patch is what the server holds, as far as the
  screen knows, until a request sent after the mutation answers for that query (a
  `refetch(query)`, a poll, new variables, the next mutation's refetch). Graphcache (9.0.3)
  asks one kind of query itself all the same, without an updater for the mutation: every query
  that reads an object of the result's type, a list or not, when the result is an object it has
  not seen (an added comment asks the comments again, and each comment shown). Use it when the
  value written is the server's for sure; otherwise the refetch is one request per query.
- Mutations that overlap stack as optimistic values do: a later patch of the same field wins
  while both run, and each is taken back or kept on its own.
- On a mutation that returns a scalar, `optimistic` is already this value; both together is
  NOGQL1125, which says to keep `patch`. With Graphcache, its `updates` config keeps working
  beside a patch: an updater writes what it writes when the result arrives, the patch the
  rest.

#### Lists: `remove` and `insert`

```tsx
// src/TodoLines.tsx
import { startMutation, startQuery, temporaryId } from './graphql';

export function TodoLines({ limit }: { limit: number }) {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit });
  const add = (text: string) =>
    mutation.addTodo(
      { text },
      { insert: { into: query.todos({ limit }), value: { id: temporaryId(), text, status: 'OPEN', author: query.viewer } } },
    );
  return (
    <ul>
      {todos.map((todo) => (
        <li key={todo.id}>
          {todo.text} <button onClick={() => mutation.deleteTodo({ id: todo.id }, { remove: todo })}>Delete</button>
        </li>
      ))}
      <li>
        <button onClick={() => add('Another one')}>Add</button>
      </li>
    </ul>
  );
}
```

- `remove: todo` (an object read from query data, `{ __typename: 'Todo', id }`, or an
  array of them) hides that object from every list of every mounted query and feed
  while the mutation runs, and until those lists have data from after it; it is taken
  back when the mutation fails. With `refetch: false` a delete is one request. A feed
  keeps the pages it has loaded. Mutations apply in the order they were called: removing
  an object an earlier `insert` still shows hides it too, and so does an optimistic value
  of it change it. Once the insert's mutation returns, what they do to the inserted object
  they do to the object the server returned in its place, for as long as they apply: the
  row stays hidden, or patched, under its new id.
- `remove: { from: feed, value }` (`value` an object or an array of them, as above) hides
  them from that feed only, what `startPages()` returned, root or nested (page one in its
  parent's object, where the parent's query shows it): another list that shows them (a
  query, another feed) keeps them. Pending and taken back like `remove`; the feed is the
  list it showed when the mutation was called, as for `insert: { into: feed }`. A `from`
  that is not a feed is NOGQL1126.
- `insert: { into, value, at }` shows `value` in the list `into` names, at its start
  (`at: 'start'`, the default) or end. `into` is the list where the code reads it: a
  field of the query root (`query.todos({ limit })`), of an object with key fields
  (`todo.comments({ first: 20 })`), or what `startPages()` returned (`into: feed`). The
  compiler resolves it when it compiles the call, to the parent object and the field's
  response key: arguments are literals, constants, or read like the query that shows
  the list reads them (`{ limit }` above, without function calls: NOGQL1128). With values
  read like that, the list is the one whose query has the same values: two mounted
  `TodoLines` with different limits each show only their own inserts, also when a fragment
  reads the list (`todo.comments({ first })` in a component given `todo`). The list is decided
  when the mutation is called: `into: feed` is the list the feed shows then (its arguments,
  and the object a [list that belongs to something](#a-list-that-belongs-to-something)
  belongs to), and the item stays there while the call site shows another list (another
  issue's comments): other readers of that list keep showing it, at the end too, and the
  call site shows it again when it comes back. A list a definition returns is named as
  `startQuery()` or `api.live()` handed it out: `into: timeline` where
  `timeline = startQuery(timelineQuery, id)` (the definition may read it with `?.` and fall
  back with `?? []`), a member of what it returns (`into: data.messages`), or
  `into: current.data.value!`. The runtime finds where it shows, so the new item shows there
  (and, when the list's object has key fields, in the other lists of that object's field read
  with the same arguments). A list made in the code (`feed.pages.flatMap(...)`, a filtered
  copy, a `?? []` written at the call) is in no query: NOGQL1127.
  A feed is followed to its `startPages()` wherever it comes from: the same module, a
  hook that returns it, a prop it is handed down as (through every component that renders
  the one inserting), a context it is provided through (to every provider); where it cannot
  be (kept in a store, a context no component of the project provides, a prop of a component
  nothing in the project renders), the insert is not checked and NOGQL1276 says so.
- `value` has the key fields (`temporaryId()`, from the generated module, makes an id
  that cannot collide) and every field the items of the list `into` names read, in any
  query or feed of the project that shows that list: a field left out is NOGQL1129 naming
  the component that reads it, so the list always shows the new object at once. Write
  `null` or `[]` for what it has none of yet. A list of objects is `[]`, a list of
  literals, or `files.map((file) => ({ id: temporaryId(), name: file.name }))` (`flatMap`
  too), each item checked like the value; a nested object is a literal (the compiler writes
  its `__typename`) or query data, like the viewer, whose own query has to select what the
  list reads of it (the error names the read to add). A field with arguments
  (`avatar(size)`, `comments(first)`) is written once: the new object's value whatever the
  arguments. Other lists of the same type (other arguments, another field) show it where it
  has every field their items read; in development, one it is missing a field for says which.
- When the mutation succeeds, the object it returned (the root field's, or the one of the
  list's type in a payload wrapper) takes the value's place in the list, shown once even
  where a refetch brought it in meanwhile. An insert always refetches its list then (the
  server may order it elsewhere), `refetch: false` included; what it shows stays until
  that data is in. It is taken back when the mutation fails.
- A connection (`edges { cursor node }`) gets an edge with a cursor of its own
  (`nogql:cursor:...`, never sent). A feed inserts at the start of its first page, and at
  the end of its last page only once every page of the list is loaded: while `hasMore` is
  true, `at: 'end'` shows nothing, and the item appears when its page loads. That is
  judged on the feed the mutation named, or once it shows another list, on a mounted feed
  that still shows that one.
- Reordering is not a list operation: order the list by a field and patch that field.
  For drag-to-reorder, give each item a `position` and write the new one:

```tsx fragment
const move = (todo: Todo, before: Todo, after: Todo) =>
  mutation.moveTodo({ id: todo.id, position: (before.position + after.position) / 2 }, {
    optimistic: { id: todo.id, position: (before.position + after.position) / 2 },
  });
// The list sorts what it shows: todos.toSorted((a, b) => a.position - b.position)
```

### The cache

Every operation selects `id` (the `keyFields` config) on each object that has one, so
a normalized cache such as Graphcache can identify objects and a mutation's result
updates them.

- **Results patch what is on screen.** A keyed object in a mutation's result or a
  subscription's event is applied at once to the same object in every mounted query and
  feed, with any urql cache. For that, a mutation or subscription selects on each keyed
  object it returns the fields without arguments that any query in the project selects
  on its type (`# for other queries` in `nogql print`; nested objects get their keys),
  and a mutation selects the keyed objects of its payload whether the caller reads them
  or not (`# for the cache`). An interface or union is selected per type it can
  be (`... on Todo { id text }`); a field two of those types return differently
  (`author: User` and `author: User!`) cannot share a name in GraphQL, so it is left out
  where it would be added for other queries. A read added elsewhere in the project can change a
  mutation's document and its persisted id. `mutationResults: 'own'` in the config
  selects only what the code reads.
- **What refetches.** Each compiled operation lists every object type its response can
  contain; for a query the runtime passes them to urql as `additionalTypenames`. With
  urql's default document cache, a mounted reader (a component's query, a feed's pages,
  `api.live`, `api.watch`) is asked again after a mutation's result only where the patch
  cannot be the whole answer. The request log says why (`cause.rule`), and the mutation's
  entry lists the readers left alone (`skipped`, with the rule's words: `patched`, `holds
  none of its objects`):

  | The reader | is asked again | `cause.rule` |
  | --- | --- | --- |
  | has a list of a type in the result, or a link to it from an object not reached by key | always, even a list that came back empty | `list of Todo`, `link to User from Todo` |
  | has a root field that takes the key and another argument | always: it can stop matching | `todo(status:) may stop matching` |
  | holds an object of the result | when it reads a field the result does not carry, or one with arguments | `reads Todo.comments(first:)` |
  | follows a link the result moves (or sets to null) | unless the result carries every field it reads there, at every level, of the same type (until the answer the screen keeps the former object) | `Todo.author changed` |
  | is a feed (`startPages`) | unless its `stableUnder` names every field the result changes of items it holds, none of which it is paged by | `list of Todo (Todo.text is not in stableUnder)` |
  | holds what `remove` hides | always: the server says what it shows now | `Todo removed` |
  | holds the list an `insert` names, or its object the result does not carry | unless the result carries that list whole, as the patch shows it | `inserts into Todo.comments` |
  | holds an object the result returns with only its key (itself, in a list or an unkeyed payload) | when it reads any other field of it: the mutation can have changed it | `reads Todo.status` |
  | is asked only for an object the result reaches through a nested link with only its key (`author { id }`: it names the author and can move the link) | as above; the words count what a rule where such links do not count would save | `link to User from Todo (User only named by the result)` |
  | can hold a type the mutation can return, and this answer names none of it (`author: null`) | never: urql's document cache asks by the types it finds | in `skipped`: `the result names no User` |

  The compiler writes, per query, where it can hold each type (`open`, `reads`, and a
  feed's `pagedBy` in its artifact); when it cannot tell, the query is asked as before, and
  so is a query not mounted. `nogql print <mutation>` says the same per query, in the same
  words (a type the result holds only through a link it may not have is `when the result
  names a User`); in the todos
  example (`AllTodos` declares `stableUnder: ['status']`, so a toggle there asks none of its
  pages):

  ```text
  # after toggleTodo, with urql's document cache (mounted queries):
  #   AllTodosQuery: asked again when the result names a User: link to User from Query
  #   AllTodos_feedPagesQuery: asked again: list of Todo; when the result names a User: link to User from Todo (a feed: left alone where its stableUnder names what of author, status, text the mutation changes)
  #   useViewerQuery: asked again when the result names a User: link to User from Query
  #   SearchQuery: asked again: list of Todo; when the result names a User: list of User
  #   TeamQuery: asked again: list of Todo; when the result names a User: link to User from Todo
  #   details_todoDetailsQuery: asked again: list of Todo
  #   TodoDetails_AuthorTodos_feedPagesQuery: asked again: list of Todo (a feed: left alone where its stableUnder names what of author, status, text the mutation changes)
  #   TodoListQuery: asked again: list of Todo; when the result names a User: link to User from Comment, Query, Todo
  #   pageQueries_todoCommentsQuery: asked again when it holds the todo: reads Todo.comments(first:)
  #   report_allTexts_pageQuery: asked again: list of Todo
  #   FeedContext_useTodoFeedPagesQuery: asked again: list of Todo; when the result names a User: link to User from Todo (a feed: left alone where its stableUnder names what of author, status, text the mutation changes)
  # note, about a possible future rule where links in a result do not count as returned:
  #   AllTodosQuery: User only named by the result
  #   useViewerQuery: User only named by the result
  ```

  `stableUnder` is the feed author's word that its filter and order do not depend on those
  fields: left out, every loaded page is asked (one request per page too many, never a
  stale list); a field its paged field takes as an argument (`todoPages(status:)`) is never
  stable. A poll, `refetch(feed)` and new arguments ask as before. The `refetch` option of
  a mutation call changes all of this: `refetch: false` refetches nothing
  (the result's patch is enough, a toggle say), `refetch: ['User']` refetches the queries
  of exactly those types. Either is for that call only: what it left out, the screen
  shows from the result's patch, which is then the author's to make enough; the next
  mutation, `refetch()`, a poll or a remount asks it as if the call had not been made.
  A subscription's events patch and refetch nothing, unless its
  options say `refetch: ['Todo']`, which refetches on each event: the option given with
  the variables that opened the stream (an event of the previous variables' stream,
  arriving before Preact cleans it up, does not use the new variables' option).
- **Data cached before a patch is asked for again.** A query or feed that mounts with a
  cached result from before a patch of one of its types (a mutation with
  `refetch: false`, an event) sends one request for it, unless its request policy (the
  call's or the client's) is `cache-only`. A type counts for the objects a result returns,
  what `remove` and `insert` change and what `refetch: ['Type']` names; what `patch` writes
  beside the result counts per field: a patch of `Ticket.commentCount` makes older a cached
  query that reads a ticket's `commentCount`, not a ticket page that does not, and one of
  `Query.openCount` every query that reads `openCount`. `nogql print <mutation>` says which. Data is as new as the moment its request went
  to the network: a preload sent before the patch, Graphcache's answers and data server
  rendering restored count as older. When that request fails, the next mount asks again.
  A query that is on screen while the patch happens shows the patch instead. A mutation's
  result (with the default `refetch`) makes older only what the refetch rule would ask again
  on screen: a query that holds none of its objects, or whose data shows the values it
  returns, mounts without a request, as it stays when it is on screen.
- **A failure.** A mutation that fails, with no data, refetches nothing (urql would
  otherwise refetch every query of its types, every loaded page of a feed included). One
  that rejects with partial data (a field's resolver threw) still refetches the queries
  of the types in that data: urql's document cache invalidates by the typenames it finds
  in the response before the runtime rejects it. Graphcache writes the partial data
  instead and refetches nothing.
- **What a cache has of a query in part is not its answer.** Graphcache given the schema
  hands out what it has of a query, with `null` where it lacks a nullable field, marked
  `partial`. A query, a feed's page, `api.fetch`, `api.preload`, `api.watch` and `api.live`
  wait for the whole result instead (Suspense, `loading`), or for the error of its request,
  which a first load throws to the `QueryBoundary`; such a result never replaces a whole
  one. With `partial: true` the part shows while the rest loads. Under `cache-only` it is
  what is not in the cache.
- **With the document cache, `refetch: false` is not always free.** urql's
  `cacheExchange` drops its cached results of the types in a mutation's result whatever
  the option says; a query that subscribes again (Preact's bindings do after a re-render)
  then requests once. Graphcache keeps its data and requests nothing, but for a query with a
  list of the result's type when the result is an object new to it, which it asks itself.

**Graphcache's options from the schema.** In a package that depends on
`@urql/exchange-graphcache` (or with `graphcache: true` in the config), `nogql codegen`
writes `graphql.cache.ts` next to the generated module, and keeps it current wherever the
generated module is (the Vite plugin, `@nogql/unplugin`, `withNogql()`, `nogql check`;
`nogql codegen --check` in CI fails when it is not):

```ts fragment
import { cacheExchange } from '@urql/exchange-graphcache';
import { graphcache } from './graphql.cache';

cacheExchange({ ...graphcache, updates }); // graphcache = { possibleTypes, keys }
```

- `possibleTypes`: each interface and union with its object types. Graphcache (8.1 and
  newer: older ones ignore it, NOGQL1250) matches fragments by it instead of guessing, and
  no longer warns "Heuristic Fragment Matching". It turns no partial results on.
- `keys`: what nogql identifies objects by, from `keyFields`. `() => null` for each object
  type with none of them (a connection, an edge, a payload: Graphcache keeps it inside its
  parent rather than warning "Invalid key"), and a function for a type keyed by anything
  else than Graphcache finds by itself (`id`, `_id`): a key of one field is its value (as
  JSON when it is empty or starts with a quote: Graphcache takes an empty key for none), of
  several (`keyFields: ['id', 'slug']` on a type with both) their values as a JSON array, so
  Graphcache and nogql's own matching of results, optimistic values and feed items take the
  same objects for the same one. With `keyFields: false` there are no `keys`: Graphcache's
  defaults. Your own `keys` entries go after the spread and win.
- `graphcache: 'schema'` also adds `schema`, urql's minified introspection of the whole
  schema (`/*#__PURE__*/ JSON.parse('…')`): Graphcache then answers a query from what it has
  of it, partial results (shown with `partial: true`; a first load still waits for the
  network), and stops saying "Invalid undefined" for the fields of a narrowed type an object
  is not, which it says without the schema whether `possibleTypes` is there or not.
- Not generated: `updates`, `optimistic` and `resolvers` are the app's, since what a
  mutation changes besides the objects it returns is not in the schema, and nogql's own
  `optimistic`, `insert` and `remove` are written per call. Never a `relayPagination()`
  resolver on a field `startPages()` reads: it answers each page with every page merged (in
  development, a page that comes back with all of the first page in it is a warning). It is
  a file of its own so a project on the document cache never loads it.

## Client state

Nothing of the app's own state goes into the cache: no client-only fields, no local
resolvers, no store to write to. State lives where React (or a signal) keeps it, keyed by
the ids the data has, and meets the data where a component reads both. Four shapes cover
most of it.

**Selection per item**: the ids, in state, a context or a signal; the data says which item
is which.

```tsx
// src/SelectTodos.tsx
import { useState } from 'react';
import { startMutation, startQuery } from './graphql';

export function SelectTodos() {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit: 20 });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const flip = (id: string) =>
    setSelected((ids) => (ids.has(id) ? new Set([...ids].filter((each) => each !== id)) : new Set([...ids, id])));
  const markDone = () =>
    mutation.markDone(
      { ids: [...selected] },
      { optimistic: [...selected].map((id) => ({ __typename: 'Todo' as const, id, status: 'DONE' as const })) },
    );
  return (
    <ul>
      {todos.map((todo) => (
        <li key={todo.id}>
          <input type="checkbox" checked={selected.has(todo.id)} onChange={() => flip(todo.id)} /> {todo.text}
        </li>
      ))}
      <li>
        <button disabled={!selected.size} onClick={markDone}>
          Mark {selected.size} done
        </button>
      </li>
    </ul>
  );
}
```

An id that left the list stays in the set and selects nothing; drop it where that matters
(`todos.filter((todo) => selected.has(todo.id))` is the selection on screen). Shared by
several components, the same set goes in a context or a signal.

**Drafts**: edits not saved yet, by id, beside the server's value. The reader asks for the
draft first and falls back to the data, so the data stays the server's.

```ts
// src/drafts.ts
import { useSyncExternalStore } from 'react';
import type { Todo } from './graphql';

const drafts = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;

export function setDraft(id: string, text: string | undefined): void {
  if (text === undefined) drafts.delete(id);
  else drafts.set(id, text);
  version++;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The draft while there is one, else the server's text. Its parameter's reads are its fragment. */
export function useDraftText(todo: Pick<Todo, 'id' | 'text'>): string {
  useSyncExternalStore(subscribe, () => version);
  return drafts.get(todo.id) ?? todo.text;
}
```

```tsx
// src/TodoEditor.tsx
import { startMutation, type Todo } from './graphql';
import { setDraft, useDraftText } from './drafts';

export function TodoEditor({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const text = useDraftText(todo);
  const save = async () => {
    await mutation.renameTodo({ id: todo.id, text }, { optimistic: { todo: { id: todo.id, text } } });
    setDraft(todo.id, undefined);
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <input value={text} onChange={(event) => setDraft(todo.id, event.target.value)} />
      <button>Save</button>
    </form>
  );
}
```

A refetch that brings new text while a draft is open does not overwrite what the user types;
the draft is dropped when it is saved.

**Computed values**: a function of the data. Typed by what it reads (`Pick<Todo, 'status'>`,
or `Todo`), its parameter's reads are a fragment: every query whose data reaches it selects
them, as for a component. Memoize it with `useMemo`, or `computed()` over a signal.

```ts
// src/stats.ts
import type { Todo } from './graphql';

/** The share of todos done, 0 to 1. */
export function progress(todos: readonly Pick<Todo, 'status'>[]): number {
  return todos.length ? todos.filter((todo) => todo.status === 'DONE').length / todos.length : 1;
}
```

```tsx
// src/Progress.tsx
import { useMemo } from 'react';
import { startQuery } from './graphql';
import { progress } from './stats';

export function Progress() {
  const query = startQuery();
  const todos = query.todos({ limit: 50 });
  const done = useMemo(() => progress(todos), [todos]);
  return <progress value={done} />;
}
```

With signals, `computed(() => progress(live.data.value.todos))` on an
[`api.live()`](#queries-as-signals) query is the same function.

**Local-only objects**: plain objects in state, shaped like the data. A component typed
`Pick<Todo, …>` takes either; one that will be saved goes in with `insert`, which shows it in
the server's list until the server's object takes its place.

```tsx
// src/Checklist.tsx
import { useState } from 'react';
import { startMutation, startQuery, temporaryId, type Todo } from './graphql';

type Line = Pick<Todo, 'id' | 'text'>;

function LineText({ line }: { line: Line }) {
  return <span>{line.text}</span>;
}

export function Checklist() {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit: 10 });
  // Typed but not sent: the app's own objects, with ids of their own.
  const [unsent, setUnsent] = useState<readonly Line[]>([]);
  const add = (text: string) => setUnsent((lines) => [...lines, { id: temporaryId(), text }]);
  const send = (line: Line) => {
    setUnsent((lines) => lines.filter((each) => each.id !== line.id));
    return mutation.addTodo({ text: line.text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text: line.text } } });
  };
  return (
    <ul>
      {todos.map((todo) => (
        <li key={todo.id}>
          <LineText line={todo} />
        </li>
      ))}
      {unsent.map((line) => (
        <li key={line.id}>
          <LineText line={line} /> <button onClick={() => send(line)}>Send</button>
        </li>
      ))}
      <li>
        <button onClick={() => add('Another one')}>Add a line</button>
      </li>
    </ul>
  );
}
```

`LineText` reads `text`, so the query selects it for the todos; the unsent lines have it
because their type says so.

## Refetching

```tsx
// src/Inbox.tsx
import { refetch, startQuery } from './graphql';

export function Inbox({ onRefreshed }: { onRefreshed: () => void }) {
  const query = startQuery({ requestPolicy: 'cache-and-network' });
  const todos = query.todos({ limit: 5 });
  const refresh = () => refetch(query).then(onRefreshed, (error: Error) => alert(error.message));
  return (
    <section>
      <button onClick={refresh}>Refresh</button>
      <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>
    </section>
  );
}
```

- `refetch(target, options?)` runs again the query `target` was returned by:
  `network-only` by default, or `{ requestPolicy: 'cache-and-network' }`. `target` is what
  `startQuery()` or `startPages()` returned, or what a hook returned of it
  (`return { viewer, refresh: () => refetch(query) }` works). Data read from a query, or
  passed to a component, is not (NOGQL1066): a child that needs to refresh its parent's
  query takes an `onRefresh` prop. Refetching selects nothing more.
- The data stays on screen: no Suspense fallback. The promise resolves once fresh data is
  in. A refetch called while a request for the same data is on its way (another refetch, a
  poll, the cache asking again, a `network-only` fetch elsewhere) shares it when that
  request was sent after this client's last mutation (sent or settled): it takes that
  request's answer and sends nothing. That answer can be as old as the request has been on
  its way: a change made elsewhere meanwhile is seen by the next refetch. A request sent
  before the client's last mutation is not shared: the refetch sends its own, so `await
  mutation(...)` then `await refetch(query)`, or a `catch` that refetches after a failed
  mutation, shows data from after it (after a mutation whose result asks the query again,
  the refetch shares that request). When urql lets go of the request before its answer
  (its last reader left), the refetch asks itself. An answer never replaces a newer one:
  for the same query and variables, an answer to a request sent before the request of an
  answer already shown is dropped before the cache stores it (the request log's outcome
  `superseded`), by `afterCacheExchange()`, which `connect()` puts after the cache. The fresh data shows in the next render; a variable read before the `await`
  keeps its old value: after `await refetch(query)`, `query` is still the data of the
  render that called it.
- When it fails, the promise rejects with a `QueryError` (urql's `CombinedError`) and the
  last good data stays. Only a first load throws, to a `QueryBoundary`; its retry (or
  mounting the component again a moment later) sends the request again.
- A result with errors is a failure, also when it has partial data (a field's resolver
  threw): it never replaces data already on screen, whether it answers a refetch, new data
  after a mutation, or a page. A first load with errors throws, with partial data too,
  unless the query asked for it with `partial: true` ([Errors](#errors)). A response with
  neither data nor errors (`{ "data": null }`) is a failure too, however the query runs
  (`startQuery()`, a feed's page, `api.live()`, `api.fetch()`, `api.query()`, `api.watch()`,
  `api.preload()`, which then counts as no preload), and a subscription event with neither
  ends the stream with that error.
- Every mounted component that started the query refetches the request it has on screen
  (its committed variables: a render React has not committed yet, like a pending
  transition, does not count). Call it from an event handler or an effect; while
  rendering it throws in development.
- You rarely need it after a mutation ([the cache](#the-cache)). A mounted query that
  has the objects a mutation returns with every field it reads is patched and not asked
  again; one with a list of their type, or a field the result lacks, is asked again by
  itself. `nogql print` on a mutation says which, per query, and why
  (`--json`: `afterMutation`):

  ```
  # after setStatus, with urql's document cache (mounted queries):
  #   BellMenuQuery: asked again: link to Ticket from Notification
  #   TicketPageQuery: patched (asked again when the result moves Ticket.assignee or Ticket.customer to an object it has only the key of)
  #   TimelineQuery: asked again when it holds the ticket: reads Ticket.timeline(first:)
  #   QueueQuery: asked again: list of Ticket
  ```

## Errors

A first load (`startQuery()`, a feed's first page, a query whose variables changed) has
nothing on screen to keep: when its result has any error, a GraphQL error or a network
error, with partial data or without, it throws while rendering. `QueryBoundary`, from the
generated module, catches it: `Suspense` and an error boundary in one.

```tsx
// src/InboxScreen.tsx
import { QueryBoundary, startQuery } from './graphql';

function Inbox() {
  const todos = startQuery().todos({ limit: 5 });
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}

export function InboxScreen() {
  return (
    <QueryBoundary pending={<p>Loading…</p>} fallback={(error, retry) => <p>{error.message} <button onClick={retry}>Try again</button></p>}>
      <Inbox />
    </QueryBoundary>
  );
}
```

- `pending` shows while a query below loads for the first time. `fallback` is an element,
  or a function of the error and `retry`: `retry` renders the children again, and the
  queries that failed ask the server again, once per retry. While the error shows, nothing
  is sent. A failed first load is held: the renders that ask for it before the boundary
  shows it (React renders again after an error, siblings under one boundary, a sibling's
  Suspense resolving) all get the same failure and send nothing. It is let go, and the next
  render that asks sends the request again, by a `QueryBoundary` retry; by input from the
  user anywhere in the page (a click, key or pointer press, a form submit, a back or
  forward navigation), which is what resets a hand-written error boundary or mounts the
  component again; and otherwise a second after the render pass that first threw it has
  finished (a reset or remount done by code alone). Another component's render or commit
  never lets it go. That second starts once the pass
  is over, so a render slower than a second does not send the request again before the
  boundary shows the error.
- An error is never dropped because a cache answered: Graphcache keeps the data of a
  result with errors (the `null` a failed field bubbled up to) and not its errors, so the
  runtime gives them back to what Graphcache answers later, on every mount and to every
  reader (`api.live()`, `api.fetch()`, `api.query()`, `api.watch()`), until an answer from
  the network without errors replaces them. A strict query throws them (a live query sets
  `error`), and `errorsOf` returns them, whatever the cache.
- It handles every error thrown below it, not only query errors: a boundary that let some
  through would surprise. Nest one around a part of the page to keep its failures there.
  It is the same for React and Preact.
- The error is a `QueryError`, urql's `CombinedError` with a message that names the
  operation and the failing path (`Inbox_InboxQuery failed at todos.0.text: …`), the
  operation as `operation` and every error as `errors`. `QueryError` is exported by
  `@nogql/runtime/react` and `/preact`.
- Later failures (a refetch, a page after the first, new data after a mutation) never
  throw: the data stays, `refetch` rejects, a feed sets `error`: a `FeedError` (a
  `QueryError` with `during`, what the feed was doing), which `feed.retry()` does again.

### Partial data

`startQuery({ partial: true })` (`startPages(page, next, { partial: true })` for a feed's
pages) shows a result that came with data and errors instead of throwing: the failed fields
are `null` where the schema allows it. `errorsOf(query)` returns the errors of the result
that data came from, `{ message, path, extensions }[]`, with `path` in field names
(`['todos', 0, 'text']`), not the aliases in the document; empty when there are none. A
refresh with data and errors replaces both; one that fails without data keeps the data and
its errors.

```tsx
// src/Authors.tsx
import { errorsOf, startQuery } from './graphql';

export function Authors() {
  const query = startQuery({ partial: true });
  const todos = query.todos({ limit: 5 });
  const errors = errorsOf(query);
  return (
    <section>
      {errors.length > 0 && <p>Could not load {errors.map((error) => error.path?.join('.')).join(', ')}</p>}
      <ul>{todos.map((todo) => <li key={todo.id}>{todo.author.name}</li>)}</ul>
    </section>
  );
}
```

`errorsOf` takes what `startQuery()` or `startPages()` returned, like `refetch`
(NOGQL1066). On a query started without `partial: true` it is an error (NOGQL1100): such a
query never shows data that came with errors, so there are none to read.

## Query options

`startQuery(options)`, and `startPages(page, next, options)` after its two functions:

| Option | `startQuery` | `startPages` | |
| --- | --- | --- | --- |
| `requestPolicy` | yes | | `'cache-first'` (default), `'cache-and-network'` or `'network-only'`, see [Request policies](#request-policies) |
| `partial` | yes | yes | Show data that came with errors, see [Partial data](#partial-data) |
| `keepPrevious` | yes | yes | Keep the data on screen while new variables load, see [Keeping data on screen](#keeping-data-on-screen) |
| `pollInterval` | yes | yes | Refetch every so many milliseconds, see [Polling](#polling) |

There is no `pause`: write the condition around the reads ([Not running a query](#not-running-a-query)).
A definition rendered with `startQuery(definition, arg, options)` takes the same options and
behaves the same; `errorsOf`, `isStale` and `refetch` take what it returned, whatever that
is: called on the `const` declared with the call (`const name = startQuery(viewerName);
isStale(name)`), they are compiled against the call itself, so a string, a number, an array
or `null` works too. Where the result travelled (a prop, a hook's return value), they find it
by its identity, which only an object has: a result that may be anything else is an error
there (NOGQL1161).

### Not running a query

```tsx
// src/Profile.tsx
import { startQuery } from './graphql';

export function Profile({ signedIn }: { signedIn: boolean }) {
  const query = startQuery();
  const viewer = signedIn ? query.viewer : null;
  return <p>{viewer ? viewer.name : 'Signed out'}</p>;
}
```

```graphql
query ProfileQuery($signedIn: Boolean!) { viewer @include(if: $signedIn) { id name } }
```

- When every root field of a query is excluded by its conditions, nothing is sent:
  `startQuery()` hands out the root with nothing in it (`__typename` only), and nothing
  suspends. `nogql print` says when: `# not sent when !signedIn`. The hook stays, paused,
  so hooks are called in the same order.
- Turning the condition on is a first load (it suspends); turning it off lets go of the
  result. `refetch` of a query that is not sent resolves at once. A feed whose first page
  is excluded (`(query, after) => (enabled ? query.todoPages({ first: 10, after }) : null)`)
  has no pages and sends nothing.
- A condition the compiler cannot decide where the query starts, such as a call
  (`isTokenValid() ? query.viewer : null`), keeps the query sent, with a warning
  (NOGQL1101): compute it into a variable before `startQuery()`.

### Polling

`startQuery({ pollInterval: 30_000 })` refetches every 30 seconds while the component is
mounted and the page is visible, one request at a time; a refetch that fails is ignored and
the data stays. A page that becomes visible again after an interval passed refetches at
once. It starts over when the variables change and stops when the component unmounts.

`startPages(page, next, { pollInterval })` polls a feed the same way. Each tick asks for
every loaded page again, as after a mutation: the list stays on screen until they are in,
and pages that overlap show each object once. A tick while `loadMore()`, a refresh or a
page's request is running is skipped. A poll that fails keeps the list and sets
`feed.error` (`during: 'poll'`); the next tick asks again, and clears the error when it gets
the pages, and `feed.retry()` refreshes once now (cause `retry`), the ticks going on at their
pace. The request log tags its requests `refetch` with cause `poll`.

### Keeping data on screen

```tsx
// src/SearchResults.tsx
import { isStale, startQuery } from './graphql';

export function SearchResults({ text }: { text: string }) {
  const query = startQuery({ keepPrevious: true });
  const results = query.search({ text });
  return (
    <ul style={{ opacity: isStale(query) ? 0.5 : 1 }}>
      {results.map((result) => <li key={result.id}>{result.__typename === 'Todo' ? result.text : result.name}</li>)}
    </ul>
  );
}
```

With `keepPrevious: true`, when the variables change the data of the previous ones stays
on screen, without a Suspense fallback, until the new data is in; `isStale(query)` is
`true` meanwhile. Only when no variable of a condition (`@include`) changed: data fetched
under another condition can lack the fields this render reads, so then it suspends. A feed
keeps its pages while the first page of the new variables loads (`isStale(feed)`). The
development check of arguments does not check reads on stale data.

### Request policies

`requestPolicy` is passed to urql as written. A mount sends the request once, whatever the
policy: the component mounts with the result its render waited for (with `'network-only'`
or `'cache-and-network'` too), and its next request (new variables, a remount, a
`refetch`) follows the policy.

- **Hydration**: the first client render of server-rendered data uses it as it is; the
  policy applies from the next render on. Until a query on a client has committed, a call
  site reads `'cache-and-network'` and `'network-only'` as `'cache-first'`, whether the
  call or the client's default (`new Client({ requestPolicy })`) says so: data urql's
  `ssrExchange` restored is not fetched again. Its next request (new variables, a remount,
  a `refetch`) follows the policy. Without server rendering the cache is empty at that
  point, so the query is sent once. With `staleWhileRevalidate`, restored data is asked
  again once per key, for the first reader that subscribes (a component, a live query, a
  `watch`; also when a render that suspended started over), never for two readers:
  `stale`, `restored` in the request log. What `<Hydrate>` sent is that request's own
  answer and is not asked again.
- **Without a cache exchange** (`exchanges: [fetchExchange]`, or `[ssrExchange, fetchExchange]`),
  urql sends a request each time something subscribes to one. A `'cache-first'` call site
  then holds what its own request brought instead of letting urql's hook subscribe again:
  a mount sends one request, readers of that request mounted meanwhile share it, and
  `refetch`, polling and later answers reach every one of them. A feed's page one, which
  the render's request brought, is held the same way: its first load is one request. Once
  none shows it, the next mount asks again, as a client without a cache does. Server-rendered data is read
  once, by the render that hydrates. nogql knows a client has a cache exchange from the
  first answer from the network (urql's document cache and Graphcache mark what they pass
  on) or by asking it for a request it cannot have (`cache-only`, which a cache answers at
  once and which otherwise ends before anything is sent).

## Pagination

Three ways, from the least to the most machinery (pattern 6, the code below, and pattern 7):

- **Page numbers**: the page is a query argument (`query.todos({ limit, offset: page * limit })`).
  One page is on screen at a time. With React, set the page in `startTransition` to keep
  the current page on screen while the next loads; Preact shows the fallback.
- **Pages as components**: a component per page, each with its own `startQuery()`, and a
  parent that keeps the cursors (`<TodoPage after={cursor} />`). Each page is its own
  request and cache entry, and suspends on its own.
- **`startPages()`**: one list, loaded page by page.

A list that belongs to something (an issue's comments, an author's todos) is
`startPages(author, ...)`: its first page comes with the parent's query
([below](#a-list-that-belongs-to-something)). A list that code outside a component reads
too (a route loader preloading its first page, a script reading every page) is a feed
definition, `definePages()` ([below](#a-list-defined-outside-components-definepages)).

Pages as components: each page starts its own query; the parent keeps the cursors.

```tsx
// src/TodoPages.tsx
import { Suspense, useState } from 'react';
import { startQuery } from './graphql';
function TodoPage({ after, onMore }: { after: string | null; onMore?: (after: string) => void }) {
  const { edges, pageInfo } = startQuery().todoPages({ first: 10, after });
  const more = onMore && pageInfo.endCursor && <button onClick={() => onMore(pageInfo.endCursor!)}>More</button>;
  return <>{edges.map((edge) => <li key={edge.cursor}>{edge.node.text}</li>)}{more}</>;
}
export function TodoPages() {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const pages = cursors.map((after, index) => (
    <Suspense key={after} fallback={<li>Loading…</li>}>
      <TodoPage after={after} onMore={index === cursors.length - 1 ? (next) => setCursors([...cursors, next]) : undefined} />
    </Suspense>
  ));
  return <ul>{pages}</ul>;
}
```

One list with `startPages()`:

```tsx
// src/AllTodos.tsx
import { refetch, startPages } from './graphql';
import { TodoRow } from './TodoRow';

export function AllTodos() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return (
    <section>
      <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <TodoRow key={edge.cursor} todo={edge.node} />)}</ul>
      {feed.error && <p>{feed.error.message}</p>}
      {feed.hasMore && <button disabled={feed.loading} onClick={() => feed.loadMore()}>More</button>}
      <button onClick={() => refetch(feed)}>Refresh</button>
    </section>
  );
}

// src/TodoRow.tsx
import type { Todo } from './graphql';
export function TodoRow({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}

// src/RecentTodos.tsx
import { startPages } from './graphql';
export function RecentTodos() {
  const feed = startPages(
    // One more than shown: a next page exists only when the 11th came back.
    (query, offset = 0) => query.todos({ limit: 11, offset }),
    (page, offset) => (page.length > 10 ? offset + 10 : undefined),
  );
  return feed.pages.flatMap((page) => page.slice(0, 10)).map((todo) => <p key={todo.id}>{todo.text}</p>);
}
```

```graphql
query AllTodos_feedPagesQuery($after: String) {
  todoPages_2e050dfb: todoPages(after: $after, first: 10) { edges { cursor node { id ...TodoRow_todo } } pageInfo { endCursor hasNextPage } }
}
query RecentTodos_feedPagesQuery($offset: Int) { todos_182860f7: todos(limit: 11, offset: $offset) { id text } }
```

- The first function reads one page from its query; its second parameter is the page
  parameter, and its default is the first page's. It is the body of its own operation,
  `<Function>_<binding>PagesQuery` (`PagesQuery` when the result is not assigned to a
  name), run once per page. The page parameter and the values it captures become
  variables, computed for each page, so they must be known when a page is requested
  (NOGQL1004); conditions on them become `@include`.
- The second function gets a page and its parameter and returns the next page's
  parameter, or `null` or `undefined` when there is none: a public API's `null` cursor
  (`endCursor`, `info.next`) ends the feed as it is. What it reads from the page is selected;
  keep it free of effects. Its parameter is the page's own parameter, so a fragment
  argument or a condition computed from it is a page variable too. Both functions are written inline (NOGQL1060) and start no
  other operation (NOGQL1061). The page parameter is a cursor, an offset or an id, never
  schema data (NOGQL1065).
- `startPages()` returns `{ pages, hasMore, loading, error, loadMore }`. Reads of `pages`
  (`flatMap`, `map`, passing an item to a component) select fields like reads of query
  data, and so do reads of a feed a hook returns (alone, in an object or in a tuple such as
  `[feed, remove]`), of `pages` taken apart with an array pattern, and of a feed handed to a component as a
  prop typed as one (`feed: Pages<TodoConnection>`, `Pages` of the generated module, or
  `ReturnType<typeof useFeed>`): what it reads of each page is selected on every page, and
  it can `insert: { into: feed }`.
- The first page suspends like a query's first load: with errors it throws to the
  `QueryBoundary`, with partial data too unless the feed has `partial: true` ([Errors](#errors)). `loadMore()`
  does not suspend: it sets `loading`, then `error` when the page fails (the pages stay;
  call it again to retry), and resolves when the page is in or failed; it never rejects.
  Calls while a page loads share it. Any later page with partial data (a field failed) is
  a page that failed, unless the feed has `partial: true`.
- Every loaded page stays subscribed. When a page changes, the parameter of the page after
  it is computed again: when it differs, the following pages are requested again with the
  new parameters, and `pages` keeps the last consistent list until they are in. A page that
  says there is no more drops the pages after it. When page one changes its members (the
  keys of its items, in order: a cache added or removed one), the pages after it are asked
  for again; when only fields of its items changed (an edit a normalized cache patched in,
  a refetch that brought the same items), they are not. Items without key fields count as
  changed when their data did.
- A list never has an object twice: an object (by its key fields, an edge by its node's)
  shows once, at its first place. Pages that overlap (the server's list changed between
  their requests: a row added ahead of an offset, a row that moved) are of different
  lists, so the feed asks for its loaded pages again, once, showing each object once
  meanwhile with `isStale(feed)` true; when they still overlap, that list stays. When that
  refresh fails, the list stays and `error` is set (`refetch(feed)` asks again); a
  `refetch(feed)` called while it runs shares it, and its promise rejects instead. An offset
  feed that asks for one more than it shows (`limit: 11`, next offset `offset + 10`) has that
  one in both pages by design: no overlap, both keep it. Which those are is read from the
  server's pages, so an optimistic `insert` or `remove` changes neither. Objects of types
  without key fields show as the server sent them. The list is the one the page function
  returns, or holds (`{ list }`, `{ items, total }`, a tuple, an object of the data that
  holds lists), or makes of its items (`list.filter(...)`); each list of a page that has
  two counts on its own. A page function that makes new objects
  (`list.map((todo) => ({ ...todo }))`) is read at the lists of key-field types its query
  selects, outside lists. A nested feed's page one has its parent's errors inside that list.
- No page is shown from a request sent before the request of a page ahead of it: such a
  page may predate an insertion or removal that moved items across its boundary, so it is
  requested again first. Pages refreshed together (by the cache, after a mutation) are
  shown together. A page loaded with `loadMore()` while the list is being refetched is
  requested again against the refetched pages before it is shown.
- When a page fails to refresh, the whole list on screen stays as it was until the page
  is in: `error` is set (during `refetch(feed)` its promise rejects instead), and
  `loadMore()` or another `refetch(feed)` asks for the page again.
- When a captured value changes (`query.todoPages({ first, after, status })` with a new
  `status`), the list starts over from the first page, which suspends. The second function
  runs with each render's values: when what it says about the loaded pages changes (a
  lower cap), the list is cut or reloaded from the first page whose parameter differs.
- `refetch(feed)` loads the pages again from the first, one after the other, up to as many
  as are loaded (fewer when the list got shorter), and shows the new list once all are in.
  Calls while one runs share it, unless this client sent or settled a mutation since it
  started: the call then starts again, and both promises resolve with that one. When it
  fails it rejects, and the list stays as it was. It resolves only on answers to requests
  sent since it started, or on their way when it started (shared, as by `refetch(query)`,
  when sent after this client's last mutation), never on what a cache had, nor on an answer
  to a request sent before that mutation that arrives first,
  whenever it is called, a layout effect right after mount included. A `loadMore()` started
  meanwhile, before or after it, appends its page behind the refreshed ones (asked for again
  when it came from before the refresh): a list on screen never mixes pages from before and
  after. A new argument, or unmounting, resolves both.
- Costs: one request per page, and with urql's document cache a mutation that returns a
  type the pages contain refetches every loaded page (see
  [Coming from urql and Graphcache](#coming-from-urql-and-graphcache)).
- A list that belongs to something is preloaded with its parent: `startPages(author, ...)`
  puts its first page in the query `author` comes from, so `api.preload` of that query (and
  its first paint) has it. A list of its own is preloaded as a feed definition
  ([below](#a-list-defined-outside-components-definepages)).

### A list read from its end: `{ previous }`

A chat, a log, an activity list opens at its newest entries, and the reader scrolls up for
older ones. In place of the second function, `{ previous }` gives the parameter of the page
*before* a page:

```tsx
// src/Chat.tsx
import { startMutation, startPages, temporaryId } from './graphql';

export function Chat({ channel }: { channel: string }) {
  const feed = startPages(
    (query, before: string | null = null) => query.messages({ channel, last: 20, before }),
    { previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) },
  );
  const mutation = startMutation();
  const send = (text: string) =>
    mutation.sendMessage({ channel, text }, { insert: { into: feed, value: { id: temporaryId(), text }, at: 'end' } });
  return (
    <section>
      {feed.hasPrevious && <button disabled={feed.loading} onClick={() => feed.loadPrevious()}>Earlier</button>}
      <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.cursor}>{edge.node.text}</li>)}</ul>
      <button onClick={() => send('hi')}>Send</button>
    </section>
  );
}
```

- `feed.pages` is in list order: the oldest page loaded first, the page the feed opened with
  last. `hasPrevious` and `loadPrevious()` are `hasMore` and `loadMore()` for the other end:
  the same promise, the same errors, one page at a time. The generated module types the feed
  by its direction: `loadMore()` on a `{ previous }` feed is a type error, and so is
  `loadPrevious()` on a forward one. `{ next }` is the second function written as an object.
- Every rule above holds with the ends swapped. Page one is the page the default parameter
  asked for (the newest), and the chain runs outward from it: a refresh asks page one again
  with its own parameter, then each earlier page with the parameter the refreshed page gives,
  as many as were loaded, shown together (never `last: n` from the oldest cursor). An object
  shows once, at its place nearest page one. A page that says there is none before it ends
  the chain. The request log names an earlier page `page (page: previous)`
  (`cause.direction: 'previous'`).
- `insert` into a `{ previous }` feed names its end (NOGQL1296): `at: 'end'` (a message sent)
  shows at once, at the end of page one, and with cursors it asks the feed nothing again: an
  item appended at the end the feed is anchored to moves no boundary of an earlier page, so
  the server's object takes the value's place and no page is refetched (the request log lists
  each page under the mutation's `skipped`, `appended at the end of a { previous } feed`;
  `stableUnder` is not consulted for them). With offsets counted from the end it would move
  every boundary, so an offset feed's pages are asked again as for any insert. `at: 'start'`
  shows once `hasPrevious` is false. With Graphcache, the cache itself asks again the lists
  of a type a mutation returns a new object of, unless an updater of the mutation's field
  says what changes (one that changes nothing will do: the insert shows the message).
- The connection spec's trap, mirrored: `hasPreviousPage` need only be accurate when paging
  with `last`/`before`, as `hasNextPage` with `first`/`after`. Page with `last`/`before` in a
  `{ previous }` feed and with `first`/`after` in a forward one.
- `definePages(page, { previous })` defines one outside components; `api.live()` of it has
  `hasPrevious` and `loadPrevious()`. A fixture of `mockClient` answers it as the server
  would: the field function gets `last` and `before`. `nogql print --fixture` writes one
  whose page one says there is a page before it and whose earlier page is empty and says
  there is none, so `loadPrevious()` ends; `nogql print` says `a feed read from its end` on
  its pages operation (`direction: 'previous'` with `--json`). A `previous` function that
  returns what is not the page parameter's type is the type error `next` gives.
- `preload` and `<Hydrate>` send page one (the newest); the browser renders it without a
  request, and `loadPrevious()` asks for the page before it.
- Both directions on one feed (a list opened in its middle) are not built yet:
  `{ next, previous }` together is NOGQL1295. Start two feeds from the entry's cursor, one
  each way.

### A list defined outside components: `definePages()`

A feed definition is the same two functions as `startPages()`, at module level, with at
most one argument after the page parameter. Components read it with
`startPages(definition, arg)`; code outside them preloads its first page or reads every page:

```tsx
// src/feeds.ts
import { definePages, type Status } from './graphql';

export const todoFeed = definePages(
  (query, offset = 0, status: Status = 'OPEN') => query.todos({ status, limit: 10, offset }),
  (page, offset) => (page.length === 10 ? offset + 10 : null),
);

// src/OpenTodos.tsx
import { useClient } from 'urql';
import { connect, startPages } from './graphql';
import { todoFeed } from './feeds';

export function OpenTodos({ status }: { status: 'OPEN' | 'DONE' }) {
  const feed = startPages(todoFeed, status);
  const api = connect(useClient());
  // Hovering the other tab starts its first page; the click usually finds it in the cache.
  const other = status === 'OPEN' ? 'DONE' : 'OPEN';
  return (
    <section>
      <button onMouseEnter={() => void api.preload(todoFeed, other)}>{other}</button>
      <ul>{feed.pages.flat().map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>
      {feed.hasMore && <button onClick={() => feed.loadMore()}>More</button>}
    </section>
  );
}

// src/export.ts
import type { Client } from '@urql/core';
import { connect } from './graphql';
import { todoFeed } from './feeds';

export async function doneTexts(client: Client): Promise<string[]> {
  const texts: string[] = [];
  for await (const page of connect(client).pages(todoFeed, 'DONE')) texts.push(...page.map((todo) => `${todo.text} (${todo.author.name})`));
  return texts;
}
```

```graphql
query feeds_todoFeedPagesQuery($status: Status, $offset: Int) {
  todos_0daaf967: todos(limit: 10, offset: $offset, status: $status) { author { id name } id text }
}
```

- The definition is one operation, `<module>_<binding>PagesQuery`, with what every reader
  reads, in any module: a component's `startPages(definition, arg)` (and what it hands to
  others), the body of a `for await` over `api.pages()`. The page function's body follows a
  definition's rules ([Queries outside components](#queries-outside-components)): it reads
  the query root, the page parameter, the argument, module constants and `const` locals
  computed from them (NOGQL1092). Several values are one object as the argument.
- `startPages(definition, arg, options?)` is the feed `startPages()` gives, with all of the
  above: `loadMore`, `refetch(feed)`, `pollInterval`, `keepPrevious`, `partial`, `insert:
  { into: feed }`. Two components with the same argument on one client share its pages;
  a new argument starts it over from page one.
- `api.preload(definition, arg)` preloads the first page under the rules of `api.preload`
  ([Queries outside components](#queries-outside-components)): the first render of that
  feed with that argument on that client uses it, finished or on its way; after a failure
  it asks again.
- `api.pages(definition, arg, options?)` is an async iterable of the pages: one request per
  page, when the loop asks for it (`network-only` unless `requestPolicy` says otherwise),
  until the second function returns `null` or `undefined`. Leaving the loop (`break`,
  `return`, a throw) requests nothing more; a page with any GraphQL error rejects the loop
  with its `CombinedError`, as `api.fetch` does, and an aborted `signal` with its reason.
- `startQuery()`, `api.fetch()` and `api.watch()` run definitions of one result, and
  `startPages()` and `api.pages()` read feed definitions: given the other kind, NOGQL1150.
- A nested feed (`startPages(author, ...)`) is not a definition: its first page is part of
  its parent's query. Use it for a list that belongs to data a query already reads, and a
  feed definition for a list that stands on its own and is read outside components too.

### A list that belongs to something

Given schema data first, `startPages()` reads the list from it. The page function is
written once and compiled twice: into the parent's selection of `author`, with the page
parameter at its default (page one, no request of its own), and into a pages operation
that reads the author again by its key for every later page.

```tsx
// src/AuthorTodos.tsx
import { startPages, type User } from './graphql';

export function AuthorTodos({ author }: { author: User }) {
  const feed = startPages(
    author,
    (author, after: string | null = null) => author.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return (
    <>
      <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}</ul>
      {feed.hasMore && <button disabled={feed.loading} onClick={() => feed.loadMore()}>More</button>}
    </>
  );
}

// src/TodoAuthor.tsx
import { startQuery } from './graphql';
import { AuthorTodos } from './AuthorTodos';

export function TodoAuthor({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo && <AuthorTodos author={todo.author} />;
}
```

```graphql
query TodoAuthorQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) { author { id ...AuthorTodos_author } id }
}
fragment AuthorTodos_author on User {
  id
  todoPages_2e050dfb: todoPages(after: null, first: 10) { edges { node { id text } } pageInfo { endCursor hasNextPage } }
}
query AuthorTodos_feedPagesQuery($id: ID!, $after: String) {
  node_ddac779b: node(id: $id) {
    id
    ... on User { id todoPages_2e050dfb: todoPages(after: $after, first: 10) { edges { node { id text } } pageInfo { endCursor hasNextPage } } }
  }
}
```

- **How later pages find the parent**, the first that applies: the query root itself
  (`startPages(query, ...)` with `query` from `startQuery()`: page one rides in that
  query, later pages are the standalone pages operation); the call's
  `refetchFrom: (query) => query.repository({ owner, name })`; the config's
  `refetch: { Board: 'board' }` (a Query field that returns the type and takes its key
  fields as arguments, checked against the schema, NOGQL1171); `node(id:)` when the type
  implements `Node`; and last, **the path each parent's query took to it**, replayed with the
  values that request was sent with. A key reads the same entity whatever happened since; a
  path reads whatever is there now, so it comes after them. `nogql print` notes both places:
  `# first page of AuthorTodos_feedPagesQuery` on the parent's field, and `# page one comes
  with TodoAuthorQuery; User through node(id:)` on the pages operation; `nogql why` lists both.
- **The parent's path**, for a type nothing reads by its key (the example after this list).
  Each query that selects page one gets a pages operation of its own, which walks the same
  fields with the same arguments: `# page one comes with BoardScreenQuery; Board through the
  path board(name: $name)` (`--json`: `refetch.path`); the feed's own is never sent. A path can be replayed when its fields are not lists, not under `@include`/`@skip`, take
  literals or the parent's variables, and narrow by a type condition on the entity alone.
  Otherwise it is NOGQL1165, which names the step and prints the config line and the
  `refetchFrom` to write. Two places in one query (`left: project(id: $a)`, `right:
  project(id: $b)`) each get their own. The parent's result notes its entity with the route as
  it is handed out (a hook, `api.fetch()`, a live query, a preload, a restored server render);
  an object no query handed out (plain data, a server component's props) has none, and
  `loadMore()` sets `error` saying so. Other values of the parent's variables are another
  list: the old pages are let go, late answers too. A later page whose path leads to no entity
  now, or to one with other key fields than page one's (`viewer.currentProject` moved), is not
  added: the pages stay and `error` says why until `refetch(feed)` or the parent's refetch.
  This check runs in production too. A type without key fields cannot be told apart: a new
  page-one object restarts the pages after it, as below, and nothing more.
- **What the page function may use**: its first parameter, the page parameter with a
  literal default (NOGQL1168: the default is written into the parent's document), and the
  values a fragment argument may be: props and parameters of the function, literals,
  values every query computes for itself. They are specialized per spread like fragment
  arguments (a `first` prop: `<AuthorTodos author={author} first={5} />`). Local state is NOGQL1167: a list
  filtered by local state is its own query, `startPages((query, after = null) => …)`.
  The source must be schema data the function received (NOGQL1169), there when the feed
  starts (not `null` or `undefined`: NOGQL1235), and the page function reads no other
  schema data (NOGQL1170).
- **Page one is the parent's object**: no request at mount, and it updates with the
  parent. A new page-one object (the parent refetched, a mutation refreshed it) is page
  one refreshed now: when its members or its next parameter changed, the pages after it are
  requested again with the parameters it gives, and the old list stays until they are
  consistent with it, as in any feed. A page one with the same members as before (only
  fields of its items changed) asks for nothing.
- `refetch(feed)` reads every page, page one too, through the pages operation, and that
  list is shown until the parent hands over a newer page one. `refetch()` of the parent
  refreshes page one and, through it, the rest.
- When the source is another entity (a new prop), the list starts over from that entity's
  page one, which is already in the parent's data: nothing suspends. While a parent's query
  started with `keepPrevious` loads other arguments, the feed shows the previous parent's
  pages, with `isStale(feed)` true, and then the new parent's from its page one.
- A nested feed's errors are its own page requests' errors and the parent result's errors
  inside its list (not the parent's other errors). Page one with such errors throws to the
  `QueryBoundary`, like a feed's own first page, unless the feed has `partial: true`; then
  `errorsOf(feed)` lists them (the parent's query needs `partial: true` too, or it throws first).
- Optimistic values, `remove`, `remove: { from: feed }` and `insert: { into: feed }` apply as in other feeds. Page one
  is the parent's: what is inserted at its start goes into the parent's list and shows until
  the parent's query has the server's data. A parent without key fields (a `refetchFrom`
  type) is found where the parent's query had it when the mutation was called: that
  query, its variables and the path to the list (read by the parent's path: where its result noted it).
- In development, a later page whose entity is not the one page one came with (a
  `refetchFrom` that reads another entity) throws, naming `refetchFrom` or the config entry
  (read by the parent's path, it is the `error` above instead, in production too).
  The argument check compares page one with what the parent's query was started with (a
  value every query computes, read again where the parent starts) and later pages with
  their own request, so one list is never made of pages fetched with two values.
  The entity check compares key fields: a parent without them cannot be told from another one,
  and its later pages are not checked.
- **Use the standalone form** for lists driven by local state (a search box, a filter in
  `useState`), and for top-level lists whose route does not render their parent.

A `Board` has no id and no Query field that takes its key: later pages walk the path
`BoardScreen`'s query took, `board(name: $name)`, with the `name` its request was sent with.

```tsx
// src/BoardTodos.tsx
import { startPages, type Board } from './graphql';

export function BoardTodos({ board }: { board: Board }) {
  const feed = startPages(
    board,
    (board, after: string | null = null) => board.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}</ul>;
}

// src/BoardScreen.tsx
import { startQuery } from './graphql';
import { BoardTodos } from './BoardTodos';

export function BoardScreen({ name }: { name: string }) {
  const board = startQuery().board({ name });
  return board && <BoardTodos board={board} />;
}
```

```graphql
query BoardScreen_BoardTodos_feedPagesQuery($after: String, $name: String!) {
  board_023fdf6d: board(name: $name) {
    todoPages_2e050dfb: todoPages(after: $after, first: 10) { edges { node { id text } } pageInfo { endCursor hasNextPage } }
  }
}
```

## Queries outside components

A query that something outside a component needs (a route loader, a hover handler, a
Worker, a script) is a definition: a module-level const made with `defineQuery()`. Its
callback takes the query root and at most one argument, and returns what to read:

```tsx
// src/queries.ts
import { defineQuery } from './graphql';

export const todo = defineQuery((query, id: string) => query.todo({ id }));

// src/TodoLink.tsx
import { useClient } from 'urql';
import { connect } from './graphql';
import { todo } from './queries';

export function TodoLink({ id, onOpen }: { id: string; onOpen: (id: string) => void }) {
  const api = connect(useClient());
  // Hovering starts the request; the click usually finds the data in the cache.
  return <button onMouseEnter={() => void api.preload(todo, id)} onClick={() => onOpen(id)}>Open</button>;
}

// src/TodoPage.tsx
import { startQuery } from './graphql';
import { todo } from './queries';

export function TodoPage({ id }: { id: string }) {
  const data = startQuery(todo, id);
  return data ? <h1>{data.text} by {data.author.name}</h1> : <p>Not found</p>;
}
```

```graphql
query queries_todoQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) { author { id name } id text }
}
```

- The definition is one operation, named after the binding. What every reader reads is
  in it, wherever they are: a component that renders `startQuery(todo, id)`, a hook that
  returns it, `await api.fetch(todo, id)`, an `api.watch()` listener. `nogql print` lists
  them (`merges TodoPage_todo ... what it reads from the definition todo`), and a fragment
  spread on the data is included as usual.
- The callback may read only the query root, its argument, module constants (and members
  of one its module never writes, `page.limit`; also read through a namespace import, a
  `static` of a module-level class or a member of a default export, as in [Values every query
  can compute](#values-every-query-can-compute)) and `const` locals computed from them:
  state, signals and stores (an object its module writes) become the argument. Several
  values are one object, defaults included: `(query, { status = null, page = 0 }: Filter = {}) => ...`.
  It compiles to plain data: the operation and a function computing the variables from
  the argument, defaults evaluated once per run. So every way of running it sends the
  same document with the same variables, and a preload and a render have the same cache
  key. It returns what it reads: a field, a scalar, or several in an object, a tuple or
  `todos.map((todo) => ({ todo }))`, and readers' reads of them are in the operation.
- `connect(client)` returns the same object for the same client: in a component,
  `connect(useClient())` with urql's `useClient`. With `runtime: '@nogql/runtime'` in the
  config the generated module has definitions and `connect` without the hooks, for a
  Worker or a server (see `examples/worker`). With `/react` or `/preact`, compiled code
  imports `connect` from `@nogql/runtime` itself, so a module of definitions, or one that
  only runs them, loads no view library where it is imported.
- A definition whose root reads are all excluded for an argument
  (`(query, signedIn: boolean) => (signedIn ? query.viewer : null)` with `false`) sends
  nothing, as in [Not running a query](#not-running-a-query): its callback reads the empty
  root, so `startQuery(definition, arg)` and `await api.fetch(definition, arg)` give what
  it returns then (`null` here), `api.preload` resolves at once and `api.watch` calls the
  listener with that alone: no loading state before it.
- Call the methods on the object: `api.fetch(todo, id)`. A method taken off it
  (`const { fetch } = api`, `const fetch = api['fetch']`, `api.watch` passed as a value) is
  an error (NOGQL1120): the compiler finds a definition's readers by those calls.
  `api['fetch'](todo, id)`, called where it is written, is the same call.

| `api.` | |
| --- | --- |
| `preload(definition, arg, { signal }?)` | for a feed definition, its first page (see [`definePages()`](#a-list-defined-outside-components-definepages)). Starts the request unless the cache has it (from the network, whatever the client's default policy); resolves when it is in, and rejects only when `signal` aborts. The first render of that request on that client within 30 seconds uses it, whatever its policy (with `network-only` or `cache-and-network`, the call's or the client's, it reads the cache); a later render, or one on another client, follows its policy. After a failure, or partial data with errors, the render asks again and follows the first-load rule ([Errors](#errors)); a render that started while the preload was still on its way shares that request, and its failure. `retry` of a `QueryBoundary` asks again either way. When the definition's default throws, nothing is sent and it resolves: the render throws the error. Throws while rendering, in development |
| `fetch(definition, arg, options?)` | the definition's result (`network-only` unless `requestPolicy` says otherwise: the answer to a request sent after this client's last mutation as of the call, not one urql shares from before it); rejects with `CombinedError` on any GraphQL error, partial data included (there is no `partial` here), with the error of a default that throws, and with `signal`'s reason when it aborts |
| `pages(definition, arg, options?)` | a feed definition's pages, read with `for await`: one request per page as the loop asks for it (`network-only` unless `requestPolicy` says otherwise), until the second function returns `null`; leaving the loop requests nothing more, and a failed page rejects as `fetch` does |
| `watch(definition, arg, listener)` | calls the listener with `{ data, loading, error }` as the result changes (cache updates, optimistic values); returns `stop`, and `stop.update(arg)` runs it with a new argument, keeping `data` until that is in |
| `query((query) => ..., options?)` | an operation of its own per call site, written inline; values it captures are variables, evaluated when it is called, and what it returns is read with that call's values: the properties it reads of an object around it (`settings.limit`, `flags[key]`, `'wide' in flags`, `settings.page?.limit`, and `this.limit`, `this.#limit` or `#limit in this` where the function is an arrow in a method, an accessor or a field of a class or an object literal) are copied at the call, so calls in flight at once each get their own (an argument that is an input object or a list is copied as deep as its input type goes, a type that holds itself included, so changing it while the request is in flight changes neither what is sent nor what the result is read with; an object it uses whole, `Object.keys(flags)`, passed to a function or with a method called on it (`this.#describe()`), is the object itself: a condition on its properties fetches the field regardless, and an argument read from it is an error that says to read it into a `const` before the call) |
| `mutation.field(args, options?)` | as `startMutation()`: optimistic values show in the components mounted on the client |
| `subscription.field(args)` | an async iterable of the events, read with `for await`; leaving the loop unsubscribes |
| `live(definition, arg, options?)` | with `signals: true`: the result as signals `{ data, loading, error }`, see [Queries as signals](#queries-as-signals) |

```ts
// src/report.ts
import type { Client } from '@urql/core';
import { connect, definePages } from './graphql';

export async function openTexts(client: Client): Promise<string[]> {
  const api = connect(client);
  const texts: string[] = [];
  for (let offset = 0; ; offset += 10) {
    const page = await api.query((query) => query.todos({ status: 'OPEN', limit: 10, offset }));
    texts.push(...page.map((todo) => todo.text));
    if (page.length < 10) return texts;
  }
}

// Every page of a connection, each after the cursor of the one before (examples/todos/src/report.ts).
const everyTodo = definePages(
  (query, after: string | null = null) => query.todoPages({ first: 50, after }),
  (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
);

export async function allTexts(client: Client): Promise<string[]> {
  const texts: string[] = [];
  for await (const page of connect(client).pages(everyTodo)) texts.push(...page.edges.map((edge) => edge.node.text));
  return texts;
}

export async function firstAdded(client: Client): Promise<string> {
  for await (const todo of connect(client).subscription.todoAdded()) return todo.text;
  return '';
}
```

- Cancelling: `preload`, `fetch`, `pages` and `query` take `{ signal }` (an `AbortSignal`; urql's
  `context.fetchOptions.signal` works too). When it aborts, the promise rejects with its
  reason (an `AbortError`) at once and the request is let go: urql tears it down when no
  component or watcher reads it too, which aborts the fetch, and an answer that comes anyway
  reaches nothing of the call. An aborted signal sends nothing. `api.watch` stops with
  `stop()`. Mutations take no signal: urql never tears a mutation down, so its request
  cannot be aborted once sent.
- In a route loader, start the preload and return: `void api.preload(todo, params.id)`.
  Awaiting it holds the navigation until the data is in; without, the page renders at
  once and suspends on the request in flight. The preload is used when the render passes
  an equal argument (key order and `undefined` members do not count); in development, a
  render of the same definition with another argument within 5 seconds of a preload
  nothing used warns that it sends a second request: compute the argument once, from the
  route, for both.
- Data handed to a place that takes anything (`JSON.stringify`, `Response.json`,
  `postMessage`, `console.log`) is read there at runtime, where the compiler cannot see
  it: only the fields code reads are fetched. When nothing reads a field of it, that is a
  warning (NOGQL1096): send the fields you mean, `todos.map((t) => ({ id: t.id, text: t.text }))`.
- Costs: every preload, fetch and render of a definition fetches what all its readers
  read. A script that reads every comment of a todo makes each `TodoPage` fetch them too:
  when readers want very different fields, give them separate definitions. Two definitions
  of the same query are a warning (NOGQL1094), only where running one in place of the other
  sends the same request and fetches what both readers read: arguments computed alike
  from the same constants (`size` declared in two modules is two values), readers
  that pass one fragment the same arguments, and readers of one that read nothing the
  readers of the other do not (two `node(id)` definitions for a page and a hovercard
  that read different fields are two queries). A component's own `startQuery()` that
  repeats a definition is not detected, so run the definition there instead.

## A slow part of a page

One request, its answer in parts: what the components inside `<Later>` read comes after the rest
of the response (`@defer`). `<Later>` is a `QueryBoundary` whose children's data may arrive later,
with the same `pending` and `fallback(error, retry)`; the header shows with the first part, the
comments when theirs arrives. The types do not change: `Comments` takes `Todo`.

```tsx
// src/TodoPage.tsx
import { Later, startQuery, type Todo } from './graphql';

export function TodoPage({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return <p>Not found</p>;
  return (
    <article>
      <h1>{todo.text}</h1>
      <Later pending={<p>Loading comments…</p>} fallback={(error, retry) => <button onClick={retry}>Try again</button>}>
        <Comments todo={todo} />
      </Later>
    </article>
  );
}

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 20 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}
```

```graphql
query TodoPageQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) { id text ...TodoPage_Comments_todo @defer(label: "TodoPage_Comments") }
}
fragment TodoPage_Comments_todo on Todo { comments_eff763b6: comments(first: 20) { body id } id }
```

- A part is what the components rendered inside one `<Later>` read: each one's fragment is spread
  with `@defer(label: "<Function>_<Component>")` (`_2`, `_3` for more of the pair in one function),
  the function after its module as fragment names have it (`TodoPage_Comments` in `TodoPage.tsx`,
  `list_Row_Comments` for `Row` in `list.tsx`), so two modules' parts never share one. The label
  is in the document, so in the persisted id. A tag picked at run time (`const Read = open ?
  Comments : Done`, `byKind[kind]`) is a part for each component it may be, labelled after each
  (`TodoPage_Comments`, `TodoPage_Done`). In a list row, `<Later>` in the row's
  component is one part per row; so is a component with `<Later>` rendered for two objects
  (`<SlowRow todo={first} />`, `<SlowRow todo={second} />`): one label, a part at each.
- What `pending` and `fallback` render shows while the part is on its way, or instead of it: a
  component given there (`pending={<Title todo={todo} />}`) is not part of it, its data comes
  with the first part.
- Read the slow fields in a component inside `<Later>`: a read written inside it in the parent's
  own code (`{todo.comments().length}`, or a prop, `count={todo.comments().length}`) runs before
  the part arrives (NOGQL1344). A field also read outside `<Later>` comes with the first part, key
  fields always (of each member, for a union's object); `nogql print` says so on the field
  (`# with the first part: also read at ...`) and `nogql why` on a read inside a part names the
  part. A read outside under another condition does not count: in `open ? <Later><Title
  todo={todo} /></Later> : <Title todo={todo} />` the part has `text` whenever `open`. A `<Later>`
  that defers nothing is NOGQL1345.
- `<Later>` shows its children when every field the part brings is on its object. A part with a
  field it may not bring (`{open && todo.done}` in the component, a field whose arguments are the
  component's) cannot be told by its fields: that `<Later>` shows its children once the whole
  response is complete.
- The server must answer `@defer` (graphql-js 17 with `experimentalExecuteIncrementally`, GraphQL
  Yoga, Apollo Server do): the compiler reads it from the schema. Without the directive in the SDL,
  `<Later>` is NOGQL1347; `later: 'defer'` in the config says the server answers it anyway.
- In a feed's rows (`startPages`), `<Later>` around a row's slow part is one part per row of
  every page: each page's request carries the `@defer`, and a nested feed's page one, which comes
  with its parent's query, has the part there under the same label. In a signals component,
  `<Later>` around a component given `api.live()` data defers it in the live query; what a
  `computed` or an `effect` reads comes with the first part like any read outside `<Later>`. The
  runtime shows these parts as below.
- A part inside a mutation's or a subscription's result is an error (NOGQL1346). A mutation's
  result is awaited whole: `await mutate()` resolves with it, its optimistic value gives way to it
  and the cache writes it once, so nothing shows its first payload early. Each event of a
  subscription is already whole. `lazy()` never makes a part; around a lazy component, `<Later>`
  defers its fields as for one imported, and its code loads when it renders, once the part came
  (`pending` shows until both are in).

### What `<Later>` does while the page runs

- **One request.** The first payload answers a first load: the page renders with it, each
  `<Later>` whose part has not come shows `pending`, and only the objects on a part's path are
  new when it arrives, so memoized components beside it do not render again. A server that
  answers in one piece never shows `pending`.
- **Only a first load shows parts as they come.** A refetch, a poll, an ask after a mutation,
  `keepPrevious` with new variables and a server's render show what they bring once the
  response is complete; a `<Later>` never goes back to `pending` for data on screen. With
  `keepPrevious`, the previous object and its parts stay until the new one's response is complete.
- **A part that fails** shows that `<Later>`'s `fallback(error, retry)` with the errors that came
  under its object; the rest of the page stays. `retry` asks the query again (`refetch: retry`)
  and shows its answer once complete. With `partial: true`, a nullable field that failed is
  `null` and `errorsOf(data)` lists it. A response that ends without the part (a connection cut)
  shows "the part TodoPage_Comments did not arrive"; a part that never comes stays `pending`.
- **Leaving the page midway** ends the response with its last reader; coming back asks once
  (`stale`, cause `parts`): urql's document cache keeps the first payload of a response left
  midway, which is no answer.
- **Mutations**: an optimistic value or a mutation's result never writes a field a part has not
  brought, so a `<Later>` never shows its children early.
- **A feed's rows**: page one and each `loadMore()` show their first payload, and each row's part
  as it comes; a refresh of the feed shows what it brings once complete. A row's part that fails is
  that row's `<Later>`'s: the page stays, and `retry` asks that page again
  (`page ... (refetch: retry)` in the request log).
- **`api.live()`**: a live query's first load shows its parts as they come; `refetch()` shows what
  it brings once complete. Its `error` signal is the query's own: a part that fails shows its
  `<Later>`'s fallback while `error` stays `undefined` and the rest stays, and `retry` sends one
  request (`query ... (refetch: retry)`).
- **On the server** (`api.fetch`, `api.preload`, the HTML pass, `<Hydrate>`) a result is sent
  only when complete: the HTML has every part, and the browser hydrates it without a request.
- **Formats**: graphql-js 17's incremental delivery (`pending`, `incremental` by `id`,
  `completed`, as `experimentalExecuteIncrementally` sends it) and the earlier one (parts by
  `path` and `label`, `legacyExecuteIncrementally`), over `multipart/mixed` and over
  `text/event-stream` (GraphQL over SSE: an `event: next` per payload, `event: complete` at the
  end). A part that fails as a whole in graphql-js 17 arrives as
  `completed[].errors`, which urql (6.0.4) drops; nogql keeps them.
- **Graphcache** (9.0.3): as above. Graphcache hands out a read of its cache that lacks a
  deferred part as still coming, also once nothing of it is on its way, and urql (6.0.4) then
  forwards no other request of that query. nogql knows when the response ended: after a part that
  failed or a connection cut, `<Later>` shows its fallback, and `retry` sends one request
  (nogql lets urql go of the query first). Mounting a query whose cached data lacks a part (the page
  was left midway, or other queries wrote the rest) asks once (`stale`, cause `parts`). Memoized
  components beside a part render again when it arrives: Graphcache builds each result anew.
- **Why did it fetch?** Each entry of a response in parts lists its parts (`entry.parts`:
  `label`, `path`, `outcome`), and `log.parts` has them in arrival order:

  ```txt
  query TodoPageQuery: first part
  query TodoPageQuery: TodoPage_Comments at todo_ddac779b
  query TodoPageQuery: complete
  ```

  (`… failed` for a part that came as errors only, `ended without TodoPage_Comments at todo_ddac779b`
  for a cut stream; the development console prints the same lines.)
- **Tests**: `mockClient` answers `@defer` with no new syntax: a part comes once its fields
  settle (a fixture's field may be a promise), after the rest; a field that throws fails its
  part. `mockClient(fixture, { defer: false })` never splits.

## The same object again, by its key

A component given an object can read it again in a request of its own: `startQuery(todo)`. The
parent's query selects only the key; what is read from the result is asked by that key when the
component mounts, cached, refetched and suspending like any query. Reads of `todo` itself stay in
the parent's query.

```tsx
// src/Details.tsx
import { startQuery, type Todo } from './graphql';

export function Details({ todo }: { todo: Todo }) {
  const more = startQuery(todo); // this todo again, by its key: a request of its own, sent when Details mounts
  return <p>{todo.text} by {more.author.name}</p>;
}

// src/Selected.tsx
import { Details } from './Details';
import { startQuery } from './graphql';

export function Selected({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo && <Details todo={todo} />;
}
```

```graphql
query DetailsQuery($id: ID!, $keyed: Boolean!) {
  node_ddac779b: node(id: $id) @include(if: $keyed) { id ... on Todo { author { id name } id } }
}
query SelectedQuery($id: ID!) { todo_ddac779b: todo(id: $id) { id ...Details_todo } }
fragment Details_todo on Todo { id text }
```

- The object is asked the way later pages of `startPages(board, ...)` are: `node(id:)` when the
  type implements Node, else the Query field the config's `refetch` names for it (`refetch: {
  Board: 'board' }`). A type with neither is NOGQL1348, with the config line when a Query field
  fits; a type with no key at all is NOGQL1348 too: read it from the object itself.
- One request per object shown: two components mounted with the same object share it. Behind a
  guard (`{todo.done && <Details todo={todo} />}`, even on query data) a row asks only when it
  shows the part: this is the way to fetch a part only where it is shown. In every row of a list with no guard it is a request per row: `nogql check`
  notes it (NOGQL1349, on the element that renders the component, also when a hook of it does the
  read), and the operations snapshot and `nogql diff` say it on the operation (`# asked once per
  item of todos that renders Details`; `asked 2 times (todo, todo.parent) per item of todos` when
  a row hands it two different objects). Reading `todo` itself asks it with the list, in one
  request.
- `startQuery(todo)` is a hook: in a callback of a list it is NOGQL1348; render each item with a
  component of its own. A hook of the project may call it. `startQuery(todo, { requestPolicy })`
  takes the options of any query, and `refetch(more)`, `errorsOf(more)` and `isStale(more)` are
  those of the component's own query. The object may come from either side of `??` or `?:`,
  in parentheses or with `!` (`startQuery(primary ?? secondary)`).
- `startQuery(todo, { keepPrevious: true })` keeps the previous data of the same object only.
  Handed another object, the component suspends until that one is in (or shows what the cache
  has of it), as without the option: one object's data never shows under another.
- While `todo` is an optimistic object not yet on the server (its key from `temporaryId()`),
  nothing is sent and the component suspends until the mutation's answer gives it its key; it
  waits on the mutation, not on a timer. When the mutation fails, the optimistic object goes away
  and the component with it; a component unmounted before then asks nothing. A mutation whose
  result is this todo updates both queries, as it does any query holding it. Once the insert
  settles, Graphcache (9.0.3) asks every row's query again, one request per row shown: the
  result is a todo it has not seen, and it drops every other todo it holds. A todo the list
  showed only while the insert was on its way counts as not seen too (an upstream hole), so the
  new row asks once more as well. An updater for the mutation, even an empty one
  (`updates: { Mutation: { addTodo: () => {} } }`), keeps them all; nogql's own refetch rule still
  asks the list. urql's document cache asks nothing more.
- More, for coding agents: `nogql agents again`.

## A part that may come later

For a server without `@defer`, or a part another request should fetch:
The part that may come later is a component with its own query, both
preloaded together; a list that arrives in pieces is a feed ([Pagination](#pagination)).

The header below runs the todo's definition (the details panel runs it too); the comments are a
definition of their own. One function preloads both, so both requests go out at once, before anything renders (on hover, on navigation, in a router's
loader). The header shows when its answer is in; the comments, a component with its own query
under `<Suspense>`, show their fallback until theirs is. Without the preload the comments'
request would start only once the header rendered. A slow field slows only its own part: keep it
out of the fast part's definition. In server components it is two `api.fetch` calls, the slow
one awaited in a server component inside `<Suspense>`, which streams in later.

```tsx
// src/details.ts
import { defineQuery } from './graphql';

/** One todo by id: the details panel and a page's header read it, a hover preloads it. */
export const todoDetails = defineQuery((query, id: string) => query.todo({ id }));

// src/pageQueries.ts
import { todoDetails } from './details';
import { defineQuery, type Api } from './graphql';

/** The part that may come later: the todo's comments, a query of its own. */
export const todoComments = defineQuery((query, id: string) => query.todo({ id })?.comments({ first: 20 }) ?? null);

/** Starts both requests together, before anything renders: on hover, on navigation, in a router's loader. */
export function preloadTodoPage(api: Api, id: string) {
  void api.preload(todoDetails, id);
  void api.preload(todoComments, id);
}

// src/TodoPage.tsx
import { Suspense } from 'react';
import { todoDetails } from './details';
import { startQuery } from './graphql';
import { todoComments } from './pageQueries';

export function TodoPage({ id }: { id: string }) {
  const todo = startQuery(todoDetails, id);
  if (!todo) return <p>Not found</p>;
  return (
    <article>
      <h1>{todo.text}</h1>
      <Suspense fallback={<p>Loading comments…</p>}>
        <Comments id={id} />
      </Suspense>
    </article>
  );
}

function Comments({ id }: { id: string }) {
  const comments = startQuery(todoComments, id) ?? [];
  return <ul>{comments.map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

// src/TodoPage.test.tsx
import { Provider } from '@nogql/runtime/react';
import { lineOf, requestLog } from '@nogql/runtime/testing';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { connect } from './graphql';
import { mockClient } from './graphql.testing';
import { preloadTodoPage } from './pageQueries';
import { TodoPage } from './TodoPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('sends both requests together and shows the header before the slow part', async () => {
  let answer = () => {};
  const slow = new Promise<void>((resolve) => (answer = resolve));
  const client = mockClient({
    query: {
      todo: ({ id }) => ({
        id, text: 'Write the compiler', status: 'OPEN',
        author: { id: 'u1', name: 'Ada', todoPages: { edges: [], pageInfo: { endCursor: null, hasNextPage: false } } },
        // The details read five comments; the slow part asks for twenty: in flight until the test answers.
        comments: ({ first }) => (first === 20 ? slow.then(() => [{ id: 'c1', body: 'Ship it' }]) : []),
      }),
    },
  });
  const log = requestLog(client);
  preloadTodoPage(connect(client), 't1');
  // Both went out before either answered (each preload looks in the cache first: `cache` entries, no request).
  const requests = () => log.filter((entry) => entry.outcome !== 'cache');
  expect(requests().map((entry) => [lineOf(entry), entry.outcome])).toEqual([
    ['query details_todoDetailsQuery', undefined],
    ['query pageQueries_todoCommentsQuery', undefined],
  ]);

  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<Provider value={client}><Suspense fallback="loading"><TodoPage id="t1" /></Suspense></Provider>));
  expect(container.textContent).toBe('Write the compilerLoading comments…');
  await act(async () => answer());
  expect(container.textContent).toBe('Write the compilerShip it');
  // The render asked for nothing more: the two preloads answered it.
  expect(requests().map((entry) => [lineOf(entry), entry.outcome])).toEqual([
    ['query details_todoDetailsQuery', 'network'],
    ['query pageQueries_todoCommentsQuery', 'network'],
  ]);
  await act(async () => root.unmount());
});
```

## Queries as signals

With `signals: true` in the config (`nogql init` sets it when `@preact/signals`,
`@preact/signals-react` or `@preact/signals-core` is installed), `connect(client)` also has
`live(definition, arg?, options?)`: a definition's result as read-only signals of
`@preact/signals-core` that any module can read. Nothing is sent until something reads them.

```tsx
// src/client.ts
import { Client, cacheExchange, fetchExchange } from 'urql';
export const client = new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange] });

// src/queries.ts
import { signal } from '@preact/signals-core';
import { client } from './client';
import { connect, defineQuery } from './graphql';

export const todo = defineQuery((query, id: string) => query.todo({ id }));
export const selectedId = signal('1');
/** The selected todo: every module that reads it adds what it reads to `todo`'s operation. */
export const current = connect(client).live(todo, selectedId);

// src/TodoTitle.tsx
import { current } from './queries';

export function TodoTitle() {
  if (current.loading.value) return <p>Loading</p>;
  if (current.error.value) return <p>Could not load: {current.error.value.message}</p>;
  return <h1>{current.data.value?.text} by {current.data.value?.author.name}</h1>;
}
```

```graphql
query queries_todoQuery($id: ID!) { todo_ddac779b: todo(id: $id) { author { id name } id text } }
```

- `data`, `loading` and `error` are signals, changed together in one `batch`, and
  `dispose()` stops the live query for good (the signals keep what they show, `loading`
  false). They follow the rules of
  [Errors](#errors): on the first load `data` is `undefined` and `loading` is `true`; a first
  load that fails, or answers with GraphQL errors, sets `error` and leaves `data`
  `undefined`, unless `{ partial: true }` (then `errorsOf(current.data.value)` lists them); a
  refresh that fails keeps `data` and sets `error`. Mutation results, subscription events
  and optimistic values show in `data` as they do on screen.
- The argument is a value or a signal (`signal()`, `computed()`): when the signal changes the
  definition runs with the new value, `data` is `undefined` and `loading` `true` until it is
  in, or with `{ keepPrevious: true }` the previous data stays, with `isStale(data)` true. An
  answer for an earlier value is dropped. Pass the signal itself, not `selectedId.value`
  (read once, when the module loads: NOGQL1146); derive one with `computed(() => ...)`. A
  definition whose reads are all excluded for an argument sends nothing and is not loading:
  `data` is what its callback returns on the empty root, with that argument (another such
  argument gives what the callback returns for it).
- Readers may read a field with an argument or under a condition that reads any signal
  (`todo.comments({ first: size.value })`, `details.value && todo.author?.name`), or pass a
  signal's value to a function that does (`firstComments(todo, size.value + 1)`): the live
  query computes every variable of its operation where it runs and follows the signals they
  read as it follows the argument. When one changes it runs again, once per batch, and an
  answer for the old variables is dropped. Meanwhile the argument's data stays, with
  `loading` true and `isStale(current)` true; a field only the new variables select reads
  `undefined` until the answer is in, so read it with `?.` (or check `isStale`).
- A condition on the live query's own `loading`, `error` or `data` selects the field
  whatever it says. A field argument computed from its own data is an error (NOGQL1149):
  a query cannot depend on its own result. Make a second definition that follows the first,
  `api.live(comments, computed(() => current.data.value?.tags.length))`.
- A value that is not a signal (a property of a module-level object, `config.locale`) is
  read each time the live query runs, but a change of it is not followed: make it a signal,
  or call `refetch(current)` after changing it. A condition on a reader component's own
  props or state is no variable: the field is fetched whatever it says.
- Lazy and shared: the request starts when the first effect, component or `computed` that
  is watched reads a signal, and the live query stops a microtask after the last one goes
  (so StrictMode's second mount, or a component replacing another, keeps it). `.peek()`
  and a `computed` nobody watches read without starting anything: they read what the cache
  has for the argument and variables now (with nothing there, no data and `loading` true,
  or with `keepPrevious` the previous data, stale), and such a `computed` reads again when
  the argument or a signal of the variables changes. However many read it,
  there is one request. With the data in the cache, the first value is there at once, not
  loading, and a read nobody watches sees what another request (`api.fetch()`, a component)
  put in the cache since; `api.preload(definition, arg)` (finished or in flight) is used by the first live
  read as by the first render. `refetch(current)` asks the network again: it resolves when the
  answer is in and rejects when it fails. A request of the same data on its way is shared, as
  by `refetch(query)` ([Refetching](#refetching)). What it learns shows in the signals whether or
  not anything subscribes: a failure sets `error` and keeps the data (data with errors shows,
  with `partial`), until an answer without errors. One request is one result: every live
  query of the same request on the client shows that failure too, watched or not, as does a
  first load that failed elsewhere (`api.fetch()`, a component). Its request goes with the live query: one
  made while something subscribes is let go of when the last subscriber leaves, one made
  while nothing does by `dispose()` (which lets go of both); the promise then rejects with an
  `AbortError`, and urql aborts the fetch when nothing else reads it. `refetch`, `errorsOf` and `isStale` also take
  `current.data.value`.
- Options: `requestPolicy`, `partial`, `keepPrevious` and `context`, as for `startQuery()`.
- The compiler follows the live query wherever it is read: `current.data.value?.text` and
  `.peek()`, destructured (`const { data } = current`), in components, hooks, effects,
  functions, `computed()` and `useComputed()` of any module that imports it (also through a
  re-export, or a module-level `computed()` of another module), through module-level
  aliases read in other modules (`export const data = current.data`, `export const { data }
  = current`, a `computed()` that maps the data, `export { queries }` of a namespace import),
  handed to a component as the data (`current.data.value`) or its signal (`current.data`,
  typed `ReadonlySignal<Todo | null | undefined>` when the definition's field is nullable),
  and given as the value of a context of the project. It must be a module-level `const`
  (NOGQL1145): with a client per request (a server), run the definition there instead
  (`api.fetch()`, `startQuery()`). Where it goes out of sight (an object, a `let`, a class
  field, a package's function, a computed key) it is an error that names the hop
  (NOGQL1148): hand on only what is needed,
  `computed(() => ({ name: current.data.value?.author.name }))`.
- React components need `@preact/signals-react` to re-render on a signal they read: its
  Babel transform, or `useSignals()` at the top of the component. A server render does not
  subscribe: `await api.preload(todo, id)` before rendering, and the first read has the
  data. Preact's `@preact/signals` needs nothing.
- Costs: as for any definition, every run fetches what every reader reads. A live query
  lives as long as its module; what it has fetched stays in urql's cache.
- Hot updates (the Vite plugin in `serve`): a module that runs again (it was edited, or what
  it imports was: the definition's module changes when a reader does) disposes the live
  queries and feeds of its previous run, and a module that leaves the graph disposes its
  own. Modules the update runs again, up to the one that accepts it (a component with Fast
  Refresh), read the new ones. A module-level effect of a module it does not run again still
  reads the old one: the data it last had, `loading` false, nothing requested any more. Make
  that module accept the update too (`import.meta.hot.accept()`, with
  `import.meta.hot.dispose(stop)` for the effect), or reload the page.

A feed definition ([`definePages()`](#a-list-defined-outside-components-definepages)) as
signals is a live feed: `pages`, `hasMore`, `loading` and `error`, with `loadMore()`,
`retry()` and `dispose()`.

```tsx
// src/liveFeeds.ts
import { computed, signal } from '@preact/signals-core';
import { client } from './client';
import { connect, definePages, type Status } from './graphql';

export const todoPages = definePages(
  (query, offset = 0, filter: { status: Status } = { status: 'OPEN' }) => query.todos({ status: filter.status, limit: 10, offset }),
  (page, offset) => (page.length === 10 ? offset + 10 : null),
);
export const status = signal<Status>('OPEN');
/** The todos of the status chosen, page by page: a new status starts again at page one. */
export const shown = connect(client).live(todoPages, computed(() => ({ status: status.value })));

// src/TodoPages.tsx
import { shown } from './liveFeeds';

export function TodoPages() {
  return (
    <section>
      <ul>{shown.pages.value.flat().map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>
      {shown.hasMore.value && <button onClick={() => void shown.loadMore()}>More</button>}
      {shown.error.value && <button onClick={() => void shown.retry()}>Retry</button>}
    </section>
  );
}
```

- It runs the same chain of pages as `startPages()`: `loadMore()` (one promise while a page
  loads), `refetch(shown)` (every loaded page again, the list kept until they are in),
  `error` with `during` and `retry()`, `insert: { into: shown }` and `remove: { from: shown }`.
  `pages` is empty until the first page is in.
- Lazy and shared as a live query: the first subscriber starts page one (from the cache or a
  preload when there), and the last one leaving stops it a microtask later; the pages it
  showed stay readable, and the next subscriber starts again at page one. A read nobody
  watches starts nothing. A new argument, client or variable starts again at page one;
  with `{ keepPrevious: true }` the previous pages stay meanwhile, with `isStale(shown)` true.
- The compiler follows `shown.pages.value` as it follows a live query's `data.value`, under
  the same rules and errors (NOGQL1145 to NOGQL1148). `mockLive(shown, [page])` puts pages
  in it for a test.

### Sign-in and sign-out: `connect(signal)`

A browser session's client changes: none before sign-in, one per account after. Make the
client a signal of the token and give `connect()` the signal itself; the api follows it.

```tsx
// src/session.ts
import { computed, signal } from '@preact/signals-core';
import { connect, defineQuery } from './graphql';

export const token = signal<string | null>(null);
/** The session's opaque id, set with the token at sign-in: the same one the server's api names. */
export const sessionId = signal<string | undefined>(undefined);
/**
 * A client per token: a new account starts with an empty cache. Made by connect(options),
 * so that <Hydrate> can restore what the server sent into it, for this session only.
 */
export const session = computed(() =>
  token.value
    ? connect({ url: '/graphql', session: sessionId.value, fetchOptions: { headers: { authorization: `Bearer ${token.value}` } } }).client
    : null,
);
export const api = connect(session);
export const viewer = defineQuery((query) => query.viewer);
export const me = api.live(viewer);

// src/App.tsx
import { Provider } from '@nogql/runtime/react';
import { me, session } from './session';

function Profile() {
  return <p>{me.data.value?.name}</p>;
}

/** Components run on the same client: the Provider gets the signal's value. */
export function App() {
  const client = session.value;
  return client ? <Provider value={client}><Profile /></Provider> : <p>Signed out</p>;
}
```

- A change of the signal shows nothing of the last client, in the same `batch` and before
  anything reads it: `data` and `error` are `undefined`, not stale, with no optimistic
  value of the last client; `loading` is `true` when there is a client and something reads
  the live query, `false` for `null` (nothing is sent). Not with `keepPrevious`, not through
  `.peek()` or a `computed` read in that batch, and not from a late answer for the old client.
  A live query nobody observes stays lazy and reads the new client's cache.
- `live` and `watch` follow the client (a watch's listener hears `{ data: undefined, loading }`).
  `fetch`, `query`, `preload`, mutations and subscriptions use the client current when called;
  while it is `null`, `preload` resolves without sending and the others reject: nothing waits
  for the next client. A `fetch` or `query` on its way at a change rejects with an
  `AbortError`, and a subscription ends with it: its stream closes at the change, what it
  received that nobody read yet is dropped, and its next read rejects. A mutation on its way settles on its own
  client: code after `await` may run in the next session. A feed's `loadMore()` on its way (a
  component's, under the Provider of the signal's value) resolves at the change, without its
  page: the feed starts again from the new client's first page, and the old client's answer
  is never shown.
- `api.client` is the client now, or `null`. The request log says `client` for the first
  request of the new one ([Why did it fetch?](#why-did-it-fetch)).
- `connect(session.value)` at the top of a module holds the client of that moment for good
  (NOGQL1245). In development, a component that starts a query on another client of the
  same endpoint than the signal's value warns once; two `connect(signal)`s for two
  endpoints do not.
- A token refreshed for the same account is not a new client: a new client is a new
  account, and everything of the last one is dropped. Keep the client and refresh in it,
  with urql's auth exchange among the options' `exchanges` (a client made by
  `connect(options)`, which `<Hydrate>` can restore into):
  `connect({ url, exchanges: [cacheExchange, authExchange(async (utils) => ({ addAuthToOperation, didAuthError: (error) => error.response?.status === 401, refreshAuth })), fetchExchange] }).client`.
  A request the API refused with 401 is sent again with the new token, and the data on
  screen and in the cache stays.
- A server does not use this: a module the server runs makes a client per request
  (NOGQL1186), and `<Hydrate>` hands what it fetched to the browser's session. That is
  why the session's clients are made by `connect(options)`: it adds what `<Hydrate>`
  restores through to the client's exchanges, which a urql `new Client` fixes when it is
  made (under `<Hydrate>` one throws, naming this fix). Give them `{ session }` to have
  what the server renders after a switch restored too ([Server components](#server-components)):
  without it, a `<Hydrate>` that mounts under another client than the tab's last `<Hydrate>`
  had restores nothing that names no session, also after routes without one, and its readers
  ask the new client.

Feeds (`startPages()`) as signals come next.

## Server components

With React server components (Next.js's app router), a server component awaits a
definition and passes the data on as props; a client component that needs live data runs
the same definition with `startQuery()`, and `<Hydrate>` hands it what the server fetched.
Set `serverComponents: true` in the config, and in Next.js wrap the config in `withNogql()`
([Next.js](#nextjs)). See [`examples/next`](examples/next).

Preact has no server components and no `<Hydrate>` yet. A Preact app renders on the server
with urql's `ssrExchange`: render with `renderToStringAsync` of `preact-render-to-string`
(it waits for every `startQuery()`), send `ssr.extractData()` with the HTML, and `hydrate()`
in the browser with a client whose `ssrExchange({ isClient: true, initialState })` restores it.
The first render uses the restored data without a request, whatever the policy says
(`packages/runtime/test/query-edges.test.ts`, "preact server rendering"). Live queries read
it too: `await api.preload(definition, arg)` before rendering on the server.

```tsx
// src/api.ts
import { cache } from 'react';
import { connect } from './graphql';

// One client per request: React's cache() keeps it for the request's render.
export const getApi = cache(() => connect({ url: 'http://localhost:4000/graphql' }));

// src/queries.ts
import { defineQuery } from './graphql';

export const todo = defineQuery((query, id: string) => query.todo({ id }));

// src/app/todos/[id]/page.tsx
import { Hydrate } from '@nogql/runtime/react';
import { getApi } from '../../../api';
import { QueryBoundary } from '../../../graphql';
import { todo } from '../../../queries';
import { Author } from './Author';
import { Status } from './Status';

export default async function TodoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const api = getApi();
  const data = await api.fetch(todo, id);
  if (!data) return <p>Not found</p>;
  return (
    <Hydrate api={api}>
      <h1>{data.text}</h1>
      <Author todo={data} />
      <QueryBoundary fallback={<p>Could not load the status.</p>}>
        <Status id={id} />
      </QueryBoundary>
    </Hydrate>
  );
}

// src/app/todos/[id]/Author.tsx
'use client';
import type { Todo } from '../../../graphql';

export function Author({ todo }: { todo: Todo }) {
  return <p>by {todo.author.name}</p>;
}

// src/app/todos/[id]/Status.tsx
'use client';
import { startMutation, startQuery, useAction } from '../../../graphql';
import { todo } from '../../../queries';

export function Status({ id }: { id: string }) {
  const data = startQuery(todo, id);
  const mutation = startMutation();
  const [toggle, toggling] = useAction(async () => {
    await mutation.toggleTodo({ id }, { optimistic: { id, status: data?.status === 'DONE' ? 'OPEN' : 'DONE' } });
  });
  return <button disabled={toggling} onClick={() => toggle()}>{data?.status}</button>;
}
```

```graphql
query queries_todoQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) { id status text ...Author_todo }
}

fragment Author_todo on Todo { author { id name } id }
```

- **Props from a server component are a snapshot.** The fields a client component reads
  of them (`Author` above) are in the server's operation, as a component's fragment is,
  through `async` components, `await`ed promises (`params`, `Promise.all`), server
  components rendered inside `Suspense`, and a promise started and not awaited
  (`api.fetch(definition, arg)` passed as a prop, read with `use()`, `await` or `.then()`). They do not change after the page is rendered:
  for data that should, run the definition in the client component.
- **Live data is `startQuery(definition, arg)` in a client component** under `<Hydrate api={api}>`.
  `<Hydrate>` sends the results of the definitions the request's api fetched and
  preloaded (`void api.preload(definition, arg)` for one only the client components read);
  the tab's client takes them before its children render, so they render with no request
  and do not suspend, whatever the request policy (the policy applies from then on). The
  rule: a `<Hydrate>` gives its children the newest result its request has for each query,
  and a result newer than what the tab's client holds replaces it for every reader. So a
  `<Hydrate>` nested or inside a `Suspense` boundary that streams later sends what the ones
  before it did not, or fetched again since; `router.refresh()` and a navigation update the
  mounted readers without a request; and a result fetched before a mutation or an
  `optimistic` value the tab already has does not overwrite it. A result `<Hydrate>` sends
  counts as fetched when the server's request for the page started (the browser counts
  that back from when the request's HTML began to arrive, not when its own chunk did), so
  however late its part of the stream arrives it never replaces what the tab fetched,
  mutated or accepted after that; two results of one request go by when the server
  fetched them. Results of `api.query()`
  and failed results are not sent. A query no server component fetched is requested where
  the client component renders; in Next.js (with `withNogql()`) what the server's HTML pass
  fetched streams in the HTML, so the browser does not request it again, whichever client
  `<Hydrate>` has (its own, or a Provider's made by `connect(options)`). A Provider client
  the server shares between requests (made once, at module level) holds what each request
  fetched: from its second request on, `<Hydrate>` renders that request from a client of
  its own, as without a Provider, restores nothing into the shared one, and says so once,
  so no page holds or sends another request's data. Make it per request
  (`useState(() => connect({ url }).client)`).
  `<Hydrate url="/graphql">` gives the browser another address than the server's. Under
  a urql `Provider` of your own, `<Hydrate>` restores into the Provider's client and
  follows it: when the app switches clients (signing out, another account), everything
  below reads and requests with the new one, and a payload the page rendered for the
  old client is not restored into it, also when the page mounts again with it (a sign-in
  after a sign-out, a `key` on the Provider, a route the router shows again from what it
  kept); nor is what the server's HTML pass streamed for the old client, a chunk that
  arrives late included. A payload that first reaches the browser after the switch (a
  navigation the old account started, or the new one's) cannot show whose it is: it is
  not restored, and its readers ask the new client (in development, a note says so once).
  To have it restored, give `connect({ session })` the same opaque id of the signed-in
  session on the server and in the browser (a random id kept with the session, never a
  credential nor derived from one): a payload and a script name it, and only a client of
  that session restores them, after a switch, from the back/forward cache or from what the
  router kept. Without it, a switch is seen through `connect(signal)`, and when a
  `<Hydrate>` mounts under another client than the tab's last `<Hydrate>` had, also with
  routes without one between (a sign-out page): a route the router prefetched for the old
  account is not restored, and its readers ask the new client. A client made again for the
  same account (a layout that remounts it, a hot reload that runs its module again) is a
  switch too, and asks again; StrictMode's second mount and a hot reload that keeps state
  keep the client and cost nothing. Not seen: a switch before the tab's first `<Hydrate>`
  (the old account mounted none); give `session` then.
- **Server components have no hooks**: `startQuery()` and the other hooks in a function
  the server runs are an error (NOGQL1185): a function a route exports (re-exports included:
  `export { default } from './Impl'`, `export * from`, through barrels), a server action
  (the exports of a `'use server'` module, or a function whose body starts with `'use
  server'`, whoever imports it: a client component's button, usually), or one a server
  component calls or renders (through the project's functions and components, and the
  values on the way: `tabs.a` and `tabs[key]` of a constant object, `cond ? A : B`, a
  component passed as a prop or an argument and rendered where it is received, what a
  higher-order function returns or renders, `memo(A)`, `forwardRef(A)`, `createElement(A)`,
  what a library function is handed: `items.map(Row)`; and lazy loading: `await
  import('./A')`, `lazy(() => import('./A'))`, `dynamic(() => import('./A'))` render the
  module's export on the server, `dynamic(..., { ssr: false })` does not), with no `'use client'` module on
  the way; the error names where it is called or rendered. Not followed: a component kept
  where only the run decides (a `let` assigned later, an array or a `Map` filled at run
  time); React's own error reports that one when the page renders. A
  module may export both a helper the server calls and a component only client components
  render. Put `'use client'` at the top of the module that calls the hook. In a Next.js
  project the routes are its route files by their place (`page`, `layout`, `template`,
  `default`, `loading`, `error`, `not-found`, `route`, metadata files such as
  `opengraph-image.tsx` under `app/` or `src/app/`, route groups, parallel and intercepting
  routes included, private `_folders` not; `proxy`/`middleware` and `instrumentation` beside
  it), with the `pageExtensions` and `distDir` of `next.config.*`, whoever else imports them
  (a test, a story, another route). `withNogql()` hands those to the compiler and `nogql
  check` reads `next.config.*`. Elsewhere (another framework), a route is a module nothing
  in the project imports but tests; `serverComponents: { entries: ['src/routes/*.tsx'] }`
  names more. Dev servers (Vite, webpack, Turbopack) report it on the edit that causes it,
  without a restart: a route file created, a module that starts rendering the component a
  page hands it, though it does not import the module with the hook.
- **One client per request**: `connect({ url })` at the top of a module a server imports
  serves every request with one cache (NOGQL1186, a warning); wrap it in React's `cache()`.
  `connect(options)` makes the urql client: urql's `cacheExchange` and `fetchExchange` (or
  the `exchanges` you pass), with the exchange that hands out what `<Hydrate>` sent before the last one.
  The browser's client gets the `url`, `preferGetMethod` and `requestPolicy`; `fetchOptions`
  (a server's credentials) stay on the server.
- **Snapshots stay plain data**: the data a server component reads crosses into client
  components as plain objects. In development builds, the exported components of
  `'use client'` modules check what they read of their props again, so a field the server
  did not select throws, naming it, as in a client-only app.
- **Route files are named by their route**: the fragments and operations of a `page.tsx`,
  `layout.tsx`, `route.ts` (and Next.js's other route files) under `app/` take its route
  (`app/todos/[id]/page.tsx`: `todos_id_page_...`), so every route can call its component `Page`.
- **Mutations**: in a client component, `startMutation()` with `useAction()` and
  `optimistic` updates what is on screen at once. A server action runs
  `getApi().mutation.field(args)`; `revalidatePath()` (or `router.refresh()` in the
  client) renders the server components again, and the client component that called the
  action applies what it returns to the tab's readers with `api.accept(result)`, which
  updates the objects it holds wherever they are shown (`{ refetch: ['Todo'] }` also
  refetches the queries that can contain those types). A `QueryBoundary` in a server component
  takes a node as its `fallback`: a function cannot be passed to a client component.

```ts fragment
// src/app/actions.ts
'use server';
import { revalidatePath } from 'next/cache';
import { getApi } from '../api';

export async function toggle(id: string) {
  const todo = await getApi().mutation.toggleTodo({ id });
  revalidatePath(`/todos/${id}`);
  return { __typename: todo.__typename, id: todo.id, status: todo.status };
}

// in a client component: const api = connect(useClient());
// <button onClick={async () => api.accept(await toggle(id))}>Toggle</button>
```

### Signed-in apps

Data that depends on who is signed in comes from an api made per request from the
visitor's session, flagged as theirs. Pages that are the same for everyone come from an
api with the server's own credentials, never flagged. Keep the two apart:

```ts fragment
// src/api.ts
import { cache } from 'react';
import { cookies } from 'next/headers';
import { connect } from './graphql';

/** The visitor's: their session becomes the token of every request the server makes for them. */
export const getApi = cache(async () => {
  const jar = await cookies();
  const token = jar.get('session')?.value;
  return connect({
    url: process.env.API_URL!,
    preferGetMethod: false,
    fetchOptions: { headers: token ? { authorization: `Bearer ${token}` } : {} },
    clientComponentsAsVisitor: true,
    // The session's opaque id (random, kept with the session, never the token): the browser's
    // client of this session is made with the same one (`connect({ url, session })`).
    session: jar.get('session-id')?.value,
  });
});

// src/service-api.ts: the server's own, for pages that are the same for every visitor (no flag, no cookies()).
export const getServiceApi = cache(() =>
  connect({ url: process.env.API_URL!, fetchOptions: { headers: { authorization: `Bearer ${process.env.SERVICE_TOKEN}` } } }),
);
```

- **Name the session.** What `<Hydrate>` sends names the `session` it was rendered for, and the
  browser restores it only into a client of that session (the browser's session client:
  `connect({ url, session })`, see [Sign-in and sign-out](#sign-in-and-sign-out-connectsignal)). Without it, a payload
  that first reaches the browser after a sign-in, a sign-out or another account cannot say
  whose it is: it is not restored, and its readers ask again (in development a note says so,
  with the line to write).
- **Credentials stay on the server.** `connect(options)` hands every urql client option to
  the server's client (`url`, `fetch`, `fetchOptions`, an object or a function called per
  request, `preferGetMethod`, `requestPolicy`, `exchanges`, ...). The browser's client is
  made from `url` (or `<Hydrate url>`), `preferGetMethod` and `requestPolicy` only:
  `fetchOptions`, `fetch` and `exchanges`, and even their names, are in no page (the
  example's end-to-end test looks for the token in the HTML and the Flight payload of
  every page). Reading `cookies()` makes the route dynamic.
- **What the browser sends.** The tab's client requests the `url` with the browser's own
  cookies and nothing else of yours, so the GraphQL route reads the session from the
  cookie as well as from a bearer token (the example's `src/app/graphql/route.ts`). With
  persisted operations the browser sends ids only: an id is no credential, and the route
  checks the session of every request, refusing an anonymous one. Headers of the
  browser's own go in a client of your own, in a urql `Provider` above `<Hydrate>`.
- **The HTML pass.** Next.js renders client components on the server too, and a query no
  server component fetched (a client component's `startQuery()`) is sent from there. With
  `clientComponentsAsVisitor: true` it goes out with the api's options, as the visitor:
  `<Hydrate>` files them (never the client) in the server's memory under a random 128-bit
  handle, the page carries only the handle, the HTML pass makes its client from them, and
  the entry is gone when the response ended (Next.js's `after()`; at the latest some
  minutes after it was filed). Two visitors at once never see each other's options or
  data, also when one of them waits long. A handle that finds nothing (a request that
  was aborted) gives the anonymous client, silently. The browser never looks a handle up.
  Without the flag the HTML pass is an anonymous visitor, as before: what the API refuses
  it renders as the `Suspense` fallback and the browser asks again. In development nogql
  says so, once per query, naming the flag. Or leave the flag out and fetch it in the
  server component, where the api has its options: `void api.preload(definition, arg)`.
  Each `<Hydrate>`'s HTML pass is its own api's: a page's `<Hydrate>` of the visitor's api
  inside a layout's `<Hydrate>` of the server's own api renders the page's client
  components as the visitor and the layout's as an anonymous visitor (the layout's api
  keeps no flag); it does so under a urql `Provider` too. A `<Hydrate>` without the flag
  inside a flagged one uses the outer boundary's client, as the browser does.
- **Never the flag on an api with the server's own token**: what client components fetch
  with it would be rendered into a page every visitor gets. `<Hydrate>` refuses a flagged
  api, with an error in the server's log, where there is no visitor (a prerender: at build
  time, for revalidation, a static shell, a `'use cache'` scope) and when it is given the
  same one in two requests; `nogql check` warns (NOGQL1270) of a flagged `connect()` at a
  module's top level, or in a function that neither reads `cookies()` or `headers()` (also
  through a function of the project it calls, such as a `getSession()`) nor takes a
  request. It finds the flag where the options are written: in the call, a constant, a
  spread, under `satisfies` or `as const`, in a function that returns them. Where it cannot
  see them, NOGQL1186 comes without its automatic fix, which would make such a client per
  request with its flag. Neither the check nor `<Hydrate>` can tell where a token comes
  from: an api made in a function that reads the cookie but is given the server's own
  token is the visitor's as far as either can see.
- **A mutation as the member** is a server action whose api is made the same way:
  `await getApi()` there reads the action's request's cookie. Followed by
  `revalidatePath()`, the page's server components run again, and client components
  reading what they preloaded show the new data without a request of their own. A route
  handler and `generateMetadata` make the visitor's api the same way.
- **A session the API refuses (401).** A server component's `await api.fetch(...)`
  rejects with urql's `CombinedError`, whose `response.status` is 401. Send the visitor to
  sign in from one place, a helper every server fetch as the member goes through
  (`redirect()` must be called outside urql, so not from a `fetch` option):

  ```ts fragment
  async function asMember<T>(run: (api: Api) => Promise<T>): Promise<T> {
    try {
      return await run(await getApi());
    } catch (error) {
      if ((error as CombinedError).response?.status === 401) redirect('/login');
      throw error;
    }
  }
  const viewer = await asMember((api) => api.fetch(me));
  ```

  A client component's query in the HTML pass that the API refuses renders its
  `QueryBoundary` fallback, and the browser asks again with its own cookie.
- **Signing out**: a server action deletes the cookie, then the page loads again in full
  (`window.location.assign('/login')`), so the tab's client starts again, empty, and asks
  as an anonymous visitor: until then it holds the member's results. A browser that holds
  its own token can switch accounts without a full load instead, with `connect(signal)`
  ([Sign-in and sign-out](#sign-in-and-sign-out-connectsignal)). That api is the
  browser's: it takes no options, so `clientComponentsAsVisitor` and `shared` are not
  for it, and a module the server runs never makes it (NOGQL1186). Set its signal only in
  the browser: in the HTML pass a `'use client'` module's signal is one for the server
  process, every visitor's. A urql `Provider` above `<Hydrate>` gives the client
  `<Hydrate>` uses in the browser (made by `connect(options)`: `connect({ url }).client`).
  In the HTML pass a flagged api's `<Hydrate>` renders as the visitor also under a urql
  `Provider`; an unflagged one renders from the Provider's client while that client
  serves this request alone.
- **One api for every request.** An api made once (at module level) and given to
  `<Hydrate>` in two requests serves both from one cache: the second request's preload is
  answered with the first one's data, and its `<Hydrate>` sends nothing the first one
  sent. In development `<Hydrate>` says so once, naming the fix,
  `cache(() => connect({ url }))`. An api of public data made once on purpose says so:
  `connect({ url, shared: true })` (no warning, no NOGQL1186). It is an explicit word, not
  inferred from an api without `fetchOptions`: no options does not mean public data.
  `shared` and `clientComponentsAsVisitor` together throw. `shared: true` is the app's
  promise that the api fetches the same for every visitor; in development nogql reports,
  as an error once per url, what it can see of a broken one: `fetchOptions` given as a
  function that returns other options from one request to the next, and the api made
  again with options it had before after others (per request, with each visitor's; a hot
  reload makes it again with new options, which is not said). What else the options vary by (a `fetch` of your own reading
  the request) it cannot see.

**Prerendered pages** (`generateStaticParams`, `revalidate`, and with Cache Components the
static shell and `'use cache'`) are the same for every visitor: their api is the
server's own, without the flag and without `cookies()` (which would make the route
dynamic). What client components under it ask for is sent by the HTML pass as an
anonymous visitor: what the API refuses is the `Suspense` fallback in the built HTML,
and the browser asks again with its own cookie. Who is signed in can be left to the
browser altogether, with React's own hook, as the help desk example's `<Me>` does:

```tsx fragment
// src/Me.tsx
'use client';
import { useSyncExternalStore } from 'react';
import { QueryBoundary, startQuery } from './graphql';
import { me } from './queries';

const subscribe = () => () => {};

export function Me() {
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  if (!hydrated) return <span />;
  return <QueryBoundary pending={<span />} fallback={<span />}><Name /></QueryBoundary>;
}

function Name() {
  return <span>{startQuery(me).name}</span>;
}
```

While `next build` prerenders, no GraphQL server may be listening. An api for the build
can answer in the same process, with a `fetch` that runs the schema (the help desk
example uses it only when `process.env.NEXT_PHASE === 'phase-production-build'`):

```ts fragment
// src/build-api.ts
import { connect } from './graphql';
import { execute } from './server/schema';

export const buildApi = connect({
  url: 'http://in-process.invalid/graphql',
  fetch: async (_url, init) => Response.json(await execute(JSON.parse(String(init?.body)), `Bearer ${process.env.SERVICE_TOKEN}`)),
  shared: true,
});
```

With Cache Components (`cacheComponents: true`, Next.js 16):

| On a prerendered page | What happens |
| --- | --- |
| A definition fetched in a `'use cache'` function, `<Hydrate>` outside it | Not sent: the function runs in a cache scope of its own, where `cache()` makes another api. A client component reading it asks again: in the HTML pass, which Cache Components only allow inside `<Suspense>` (else the build stops), and in the browser. |
| A `'use cache'` component that fetches and renders its own `<Hydrate>` | Sent with the cached output: the built HTML holds the data, the browser asks nothing. |
| Two `<Hydrate>`s with two apis | Each sends its own; the browser asks nothing. |
| The visitor's api (flagged) in a dynamic hole (`<Suspense>` around the component that reads `cookies()`) | The shell holds the fallback; at request time the HTML pass renders the hole as the visitor, asking once. In `next dev`, Next.js renders each page's HTML again after the response to validate it; that pass asks nothing (no visitor is there). |
| A flagged api in the static shell | Refused at build time (an error in the build's log); the shell holds the fallback. |

Where a flagged api (`clientComponentsAsVisitor: true`) is used, by Next.js's render:

| Render | `<Hydrate>` | `api.fetch` / `api.preload` |
| --- | --- | --- |
| A request (the page, a route handler, `generateMetadata`, a server action) | Files the visitor's options; the HTML pass renders client components as the visitor. | As the visitor. |
| A runtime prefetch (`<Link prefetch>` to a route with Partial Prefetching that reads `cookies()`) | Sends what the server fetched to that visitor's router; no HTML pass runs. | As the visitor: the render is that visitor's alone. A prefetch holds only what cookies and caches give: a fetch inside `'use cache: private'` (with `cacheLife({ stale: 60 })`, 30 s or more) is in it; one outside stays a hole until the navigation. A dev server notes a private cache whose `stale` is under 30 s (NOGQL1271). A client component's query is in it when the server preloads it there: `void api.preload(definition, arg)` inside the `'use cache: private'` that renders its `<Hydrate>` (the visitor's api); the navigation then asks nothing in the browser. |
| `'use cache: private'` | As in a request: never stored in a server cache across requests. | As the visitor. |
| The build, a static shell, `generateStaticParams`, revalidation | Refused (an error in the log); client components render as an anonymous visitor. | Not reached: reading `cookies()` makes the part dynamic. |
| `'use cache'`, `unstable_cache()` | Refused. | Throws, where the api is made or fetches: the entry would answer every visitor. Mark it `'use cache: private'`, or fetch outside and pass in what the cached part needs. |
| Next.js's development validation of a page (after the response) | Its HTML pass sends nothing; what the payload holds renders. | — |

A render type a later Next.js adds counts as a prerender (refused) until nogql knows it.

## Fragment arguments

Props of a component that aren't schema data can drive its fragment. A prop used in a
field's arguments, or as a condition, becomes a fragment argument that whoever renders
the component supplies:

```tsx
// src/TodoItem.tsx
import type { Todo } from './graphql';

export function TodoItem({ todo, showAuthor, comments = 3 }: { todo: Todo; showAuthor?: boolean; comments?: number }) {
  return (
    <li>
      {todo.text}
      {showAuthor && todo.author.name}
      {todo.comments({ first: comments }).length}
    </li>
  );
}

// src/TodoList.tsx
import { startQuery } from './graphql';
import { TodoItem } from './TodoItem';

export function TodoList(props: { detailed: boolean }) {
  return startQuery().todos({ limit: 10 }).map((todo) => (
    <TodoItem key={todo.id} todo={todo} showAuthor={props.detailed} comments={5} />
  ));
}
```

```graphql
query TodoListQuery($detailed: Boolean!) {
  todos_40b2a072: todos(limit: 10) { id ...TodoItem_todo_0dd82ab3 }
}
fragment TodoItem_todo_0dd82ab3 on Todo {
  author @include(if: $detailed) { id name } comments_6f3bf6b4: comments(first: 5) { id } id text
}
```

- **Values** (`first: comments`) take a literal default from the destructuring. The
  caller passes a literal, something the query can compute when it starts, or one of
  its own props (which then becomes its own fragment argument). Anything else, like a
  value read from the query data, is a compile error at the place it is passed.
- **Values computed from props** (`size: n * 2`, `first: big ? 10 : 2`,
  `` locale: `${lang}-${region ?? 'US'}` ``) are a fragment argument too, one per distinct
  expression, named after the field's argument: whoever spreads the fragment computes it
  from what it passes for those props. Literals fold (`<Avatar n={3} />` gives `size: 6`);
  values of the component that starts the query become a variable computed where it starts
  (`<Avatar n={count} />` gives `$size = count * 2`); a parent that passes its own prop, or
  an expression over its own props (`n={count + 1}`), takes the computation as its own
  argument, up to the query (`$size = (k + 1) * 2`). A prop's literal default applies where
  nothing (or `undefined`) is passed. The expression may use the component's props holding
  primitives (with literal defaults, if any), literals, constants, and the operators that run
  none of the program's code: arithmetic, comparison, logical, `?:`, `??`, unary and template
  literals. A call, a local, a prop holding an object or with a default that is not a literal,
  or a module-level value next to a prop is NOGQL1005, which names that part.
- **Conditions** (`if`, `&&`, `||`, `?:`) on a prop become `@include`. If the condition
  can't be decided when the query starts (`showAuthor={todo.done}`, a spread
  `{...rest}` after the prop, a prop the component reassigns), the field is fetched
  regardless.

By default the compiler compiles fragment arguments away: each fragment is specialized
per distinct set of argument values (`TodoItem_todo_0dd82ab3` above), so documents are plain
GraphQL any server accepts, and response keys don't depend on who renders the
component. Set `fragmentArguments: 'native'` to also produce the
[fragment arguments](https://github.com/graphql/graphql-spec/pull/1081) syntax
(`...TodoItem_todo(comments: 5, showAuthor: $detailed)`) for servers that support it
(such as graphql-js 17 with `experimentalFragmentArguments`). That document goes into
the persisted manifest and sets the operation id. Its text is never sent: urql's parser
does not accept spread arguments yet, so the client sends the inline document, or only
the id when documents are stripped. Where one value reaches the same object through
spreads of different fragments (`<Child first={n} />` next to a `<Wrapper first={n} />`
that renders `<Child first={first} />`), GraphQL cannot tell the fragments' variables
are equal, so the native document uses the inline specializations there.

**Two sites, two values, one object.** Where two JSX sites would put different arguments
under one response key on one object (`<Chip user={viewer} size={24} />` next to
`<Card user={viewer} size={96} />`, one component rendered twice with two sizes, or a
grandchild the size is passed straight on to), the later site's fields are aliased under keys
of its own (`avatar_5f0e11aa: avatar(size: 96)`) and the compiler passes that element a hidden
prop, `$nogql={{ avatar_8958ccf1: 'avatar_5f0e11aa' }}`, which the component reads its keys
through and passes on wherever it passes the value on; equal values share a key. A component
that can take the prop always reads those fields through it, and rendered without it (alone in
a test with `mock()`, or where nothing collides) reads the shared key: its compiled code does
not depend on the modules rendering it, so a save of it compiles it alone. The compiler
does this only where it can prove the prop arrives (every component on the way is a function of
the project rendered by name in JSX, `memo()` of one included, whose props are destructured or
read by property, and whose read is in its own body); in development, with `verify`, a read
whose keys did not arrive throws, naming the site. These stay NOGQL2005, whose message names the
components (`Chip`, not the fragment) and why, and whose help gives that cause's recipe (each
cause has one in the registry, `nogql explain NOGQL2005`): read the field where both are rendered
and pass the value, or give one of them its own query. The causes:

- a site rendered by a call (`Chip({ user, size })`) or through `createElement`, a component
  from a prop, or a wrapper the compiler cannot see through;
- a component that hands its props object on whole (`Object.keys(props)`); `<Inner {...props} />`
  is one NOGQL1012 instead, which says the value is not passed by name there and shows
  `<Inner size={size} />`;
- a read in a helper function the value is passed to (`avatarOf(user, size)`);
- a field named in `insert: { into }`, or a feed's page (`startPages(user, …)`);
- a read of data that is not only the component's (one expression over its own and another
  root's data), which keys of its site would rename too;
- values set inside two different children (`<One />` and `<Two />` each rendering
  `<Page n={…} />`), which no site passes, and two components reading one definition's data
  (`startQuery(profile)` in each) with two values.

The sites of a feed's items get the same keys on page one and on the pages `loadMore()`
adds. A fixture's field function, an inserted value's field (written once) and Graphcache
answer every key of a field; `print --fields` gives a keyed field the reason `siteKey`.

## Testing

A screen, a component that starts queries there or in the components it renders, is
rendered on a mock client. `mockClient()` from the generated `graphql.testing.ts` is a urql
client that answers each operation by reading its document over a fixture of the schema's
roots, written by field names: `{ query: { ... }, mutation: { ... }, subscription: { ... } }`.
`nogql print --fixture Header` prints the smallest fixture for every operation the screen
starts and every one started below it (the mutations its handlers send included), as a
`const` to paste as it is:

```tsx
// src/Header.tsx
import { startQuery } from './graphql';

export function Header() {
  const { viewer } = startQuery();
  return <header>{`Hello, ${viewer.name}`}</header>;
}
```

```tsx
// src/Header.test.tsx
import { Provider } from '@nogql/runtime/react';
import { prerender } from 'react-dom/static';
import { mockClient, type ClientFixture } from './graphql.testing';
import { Header } from './Header';

const fixture = { query: { viewer: { id: '1', name: 'Ada' } } } satisfies ClientFixture;
const { prelude } = await prerender(<Provider value={mockClient(fixture)}><Header /></Provider>);
export const html = await new Response(prelude).text(); // <header>Hello, Ada</header>
```

- The printed fixture renders the screen as it is pasted. Each object has a key of its own,
  counted per type (`id: '1'`, `'2'`, ...), so a normalized cache (Graphcache) keeps them
  apart. A field the operations send arguments to as variables is a function of them, with a
  line above it showing how to answer per value (`// one answer for every id; per value:
  todo: ({ id }) => (id === '2' ? { ... } : null)`), and an argument the object has as a field
  (`id`) is its value. A feed's page field ends: the first page (the page function's default:
  `after = null`, `page = 1`) has the rows and says a next page exists (`hasNextPage: true`,
  `next: 2`), every later page has none (`({ after }) => (after ? { edges: [], ... } : { ... })`),
  so "load more" ends after one page. The first line renders the screen with the props it
  must be given (`<CharacterList filter={{}} />`), a line for each one that becomes a variable
  (`// filter: FilterCharacter; sent as $filter of CharacterList_feedPagesQuery`) or that has
  no value to write (`undefined as never`, which the test provides), and for a module-level
  `connect(client)` the screen's queries run on, how the test gives that client the fixture
  (`client.value = mockClient(fixture)` for a signal). Each example's
  `test/printed-fixture.test.tsx` pastes one and renders it.
- Written in the call, `mockClient({ ... })`, a fixture is checked as it is typed. Kept in a
  variable, it is written `defineFixture({ ... })` (from `graphql.testing.ts`) or
  `{ ... } satisfies ClientFixture`: a `const` alone widens `status: 'OPEN'` and
  `__typename: 'Todo'` to `string`, which no schema type takes, and the type error's first
  line says so (`… parameter of type '"in a const, write: const fixture = defineFixture({ ... })" | ClientFixture'`).
  With `defineFixture` a misspelled field is one short line at it (`Type '"OPEN"' is not
  assignable to type '"Todo has no field staus"'`), and either way the fixture stays one a
  test can change (`fixture.query.todo.text = 'Ship it'`).

- The data is exactly what the operation selects. A field the fixture has and the operation
  does not select is not in it, so reading it throws in development, as it would on a
  server's response. A field the operation selects and the fixture lacks fails the request,
  naming the operation, the path and the field.
- A field with arguments is a plain value, which answers every argument, or a function of
  the arguments each request sends: `todoPages: ({ first, after }) => ...` answers page one
  and every page `loadMore()` asks for; `toggleTodo: ({ id }) => ...` sees what a mutation
  sends. They are the arguments a server's resolver gets: an argument the document leaves out
  (or gives a variable that was not sent) has the schema's default, and an input object its
  fields' defaults. A value of an interface or union says its `__typename`; elsewhere the schema gives it.
- A field function that throws is a GraphQL error at that path, nulling up to the nearest
  nullable field as a server does (the first load's error, or partial data with
  `errorsOf()`). One that returns a promise is a request in flight (Suspense) until it
  settles. `throw mockClient.networkError()` fails the whole request. A subscription field
  is an async iterable, one result per event: `todoAdded: async function* () { yield {...} }`.
  One that throws, at once or between events, is an error at that field and ends it; when
  its events end, so does the subscription (`for await` finishes); when the subscription
  ends first, its iterator is closed (`return()`), also while it waits for an event.
- Mutations go through the real cache and the real optimistic code: urql's document cache
  by default, Graphcache with `mockClient(fixture, { exchanges: [cacheExchange({ ...graphcache })] })`.
  React and Preact screens, server rendering and `connect(client)` (`fetch`, `query`,
  `live`, `mutation`) run on it unchanged. Documents must be kept: with persisted operations
  only (a production build), it throws saying tests need a development build.
- `requestLog(client)` ([Why did it fetch?](#why-did-it-fetch)) on it lists what a click
  sends and why: the mutation, then what the cache asks again
  (`query TodoQuery (mutation: toggleTodo) after 1`); count requests by `outcome: 'network'`.

A server component that awaits `getApi().fetch(definition, arg)`, or a server action that
sends a mutation through it, is tested with `getApi()` handing out `connect(mockClient(...))`.
With Vitest, mock the module that exports it:

```tsx fragment
// test/search.test.tsx
let api = connect(mockClient({}));
vi.mock('../src/api', () => ({ getApi: () => api }));

it('renders the results for the query in the URL', async () => {
  const texts: string[] = [];
  api = connect(mockClient({ query: { search: ({ text }) => (texts.push(text), [{ __typename: 'User', id: 'u1', name: 'Ada' }]) } }));
  const html = renderToString(await SearchPage({ searchParams: Promise.resolve({ q: 'ad' }) }));
  expect(texts).toEqual(['ad']);
});

it('toggles the todo it is given', async () => {
  api = connect(mockClient({ mutation: { toggleTodo: ({ id }) => ({ id, text: 'Write tests', status: 'DONE', author: { id: 'u1' } }) } }));
  expect(await toggleOnServer('t1')).toEqual({ __typename: 'Todo', id: 't1', status: 'DONE' });
});
```

A page with `<Hydrate api={api}>` renders the same way: `connect(mockClient(...))` sends what
it fetched, as `connect(options)` does, and a `mockClient()` in a Provider above the page
restores it as the tab's client would, asking its own fixture only for the rest. With one
fixture, one client does both:

```tsx fragment
it('renders the todo page', async () => {
  const client = mockClient(fixture);
  api = connect(client);
  const page = await TodoPage({ params: Promise.resolve({ id: 't1' }) });
  const { prelude } = await prerender(<Provider value={client}>{page}</Provider>);
  expect(await new Response(prelude).text()).toContain('<span id="status">OPEN</span>');
});
```

A component that starts a query, a feed or a mutation with no Provider above it throws
`nogql: startPages() needs a urql client, ...`, naming the Provider and `mockClient`.
`examples/next/test` has these tests: a server page, a page with `<Hydrate>`, a server action,
a live client component with an optimistic mutation, a feed.

### What a test reads

A test reads what the app fetches, and adds nothing to it. A module the config's `tests`
globs match (that only tests import) can render the app's components and call its
definitions as any module can, but its reads of an operation the app starts are not part of
that operation: the document the app sends, and the persisted manifest, are what the app's
own modules read. Each read is checked against that document instead. One of a field the app
does not fetch is NOGQL1320 at the read: read it in the app where the data is shown, or start
a query in the test, whose document is the test's own.

```ts fragment
const todo = await api.fetch(todoById, '1');
expect(todo?.done).toBe(true); // NOGQL1320 when no app module reads done

const done = await api.query((query) => query.todo({ id: '1' })?.done); // the test's own query
```

An operation only tests start compiles as any other, and is left out of the manifest
(`nogql check`: `5 operation(s) OK (3 operations only tests use, not in the manifest)`;
`test: true` in `--json`). `nogql print` lists a test's reads it leaves out
(`# leaves out ... from test/App.test.tsx`), and `nogql why` at a test's read says whether
the app fetches it. A read the compiler could not see fails at run time in development, and
under a test runner the error says the same.

### Components given data

A component that receives data can be rendered with a fixture: `mock<T>()` from
`@nogql/runtime/testing` takes any part of a schema type. Data made in the code selects
nothing, so the compiler lets it reach the component. A field with arguments is written
by its name, as a value or a function of the arguments the component passes (in
development builds, where tests run); the compiled read of its response key
(`comments_253c1bf9`) is answered from it. Reading a field the fixture lacks throws, naming
it. `nogql print --fixture TodoCard` prints the smallest fixture the component and its
children read, to paste as the prop it is printed for: a placeholder of its type for each
field, and a list of one for a list prop (`[mock<Todo>({ ... })]`, or `mock<Todo[]>([{ ... }])`:
both compile in a test that is part of the TypeScript project). A fixture selects nothing
however the test builds it: in a list (also spread), a `const`, a conditional, a signal, an
object spread as props, or returned by a helper of the test (`makeTodo('x')`, also
`Array.from({ length: 3 }, () => makeTodo())`). What a callback written
in the component reads (`onSelect={(todo) => todo.author.name}`) is part of the data it is
called with. A custom scalar gets a value of the type `scalars` configures it as: an object
literal with a value for each member it must have, `new Date()`, `new URL(...)`, an empty
`Map` or `Set`. Its value is not schema data: the fixture lists such fields in
`mock(data, { scalars: ['price'] })`, which hands them out as they are given. A type the
compiler cannot make a value of (a class of your own) is printed as `undefined as never`,
and a `// needs a value` line names the field. A value of an interface or union is printed
as one of its object types, the first one the component narrows to (also when a child it
hands the narrowed value to reads that type's fields), with that type's fields; a comment
names the others, and `--type User` prints that one instead.

```tsx
// src/TodoCard.tsx
import type { Todo } from './graphql';

export function TodoCard({ todo }: { todo: Todo }) {
  return <article><h2>{todo.text}</h2>{todo.comments({ first: 2 }).map((comment) => <p key={comment.id}>{comment.body}</p>)}</article>;
}
```

```tsx
// src/TodoCard.test.tsx
import { mock } from '@nogql/runtime/testing';
import { renderToString } from 'react-dom/server';
import type { Todo } from './graphql';
import { TodoCard } from './TodoCard';

const todo = mock<Todo>({ text: 'Write tests', comments: ({ first }) => [{ id: 'c1', body: `first ${first}` }] });
export const html = renderToString(<TodoCard todo={todo} />); // <article><h2>Write tests</h2><p>first 2</p></article>
```

A plain object passed to a component that reads a field with arguments cannot answer that
read, and is an error (NOGQL1110); one that reads none may be a plain object.

A component that takes the signal of a [live query](#queries-as-signals)'s data as a prop
(`<TodoView data={todo.data} />`, typed `ReadonlySignal<Todo | null | undefined>`) is
rendered with a fixture in a signal: `<TodoView data={signal(mock<Todo>({ text: 'Write
tests' }))} />` (`nogql print --fixture` prints it in a signal). For a component that reads
the live query itself, `mockLive(current, mock<Todo>({ text: 'Write tests' }))` of
`@nogql/runtime/testing` puts the fixture in its `data` (`loading` false; a third argument
`{ loading, error }` sets those) without a client, and nothing is requested until it is
undone: by the function it returns, `restoreLive()`, or when the test that called it
finishes (in Vitest with its hooks imported or as globals; in Jest, after each test).
Called outside a test (a `beforeAll`), it lasts until undone. `nogql print --fixture TodoTitle`
prints that call, with what the component and the children it hands the data to read, and
what the components it renders read of the same live query themselves (the header names
them). A definition that returns an object gets a mock of each member:
`mockLive(dashboard, { todo: mock<Todo>({ text: 'text' }), me: mock<User>({ name: 'name' }) })`.

### With Vitest

Add the Vite plugin to `vitest.config.ts` (or keep it in `vite.config.ts`, which Vitest
reads). Tests run in a Vite dev server, so the argument check (`verify`) is on and documents
are kept; pass `verify: true` only when tests run compiled output of another build. Vitest's
module cache (`fsModuleCache`, on by default) needs no setting: the plugin makes the compiled
output part of each module's key, so editing a reader (or a type it imports) changes the
cached definition too, and `vitest --watch` reruns the tests of every module whose output a
change alters.

```ts fragment
// vitest.config.ts
import nogql from '@nogql/vite-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({ plugins: [nogql()], test: { environment: 'happy-dom' } });
```

### Why did it fetch?

Every operation nogql starts carries, in production builds too, why it was started:
`operation.context.nogql` is `{ id, reason, cause?, after? }`, a small object without the
variables. An exchange can read it, for example to send it as a header for the server's
logs. `after` is the `id` of the operation whose answer caused this one.

`requestLog(client)` from `@nogql/runtime/testing` collects them: every operation started
on the client from then on, by hooks, feeds, live queries and `api.*`, and also what urql's
cache asks again by itself. Each entry is `{ id, kind, operation, variables, reason, cause?,
after?, outcome?, detail? }`, where:

- `kind` is `query`, `page`, `mutation` or `subscription`;
- `operation` is the operation's name; for a mutation it is the field, as the code calls
  it;
- `id` counts from 1 in this log, and `after` refers to an entry of this log (none when
  that one came before the log started, or `clear()` removed it);
- `detail` is free text that may change between versions.

An entry means nogql started an operation, not that an HTTP request was sent. A cache may
answer it, and a component that suspends starts its operation again as the render starts
over. `outcome` is `network`, `cache` (an answer the cache gave, at once too, and nogql's own
read of the cache) or `failed` (no data, with errors or without: the call failed) once its
answer arrives, `cancelled` when urql let go of it before any answer (a request it sent
was aborted), and `superseded` when it went to the network and its answer came after the
answer to a later request of the same query and variables: `afterCacheExchange()` dropped it, and it
showed nowhere. `log.sent` is what a test asks: the lines (`lineOf`) of the entries that went
to the network (a superseded one too), in order, what the cache answered and what urql let
go of left out. `log.lines` gives every entry as one line in a stable form, with `[cache]`,
`[cancelled]` or `[superseded]` at the end of one that was no request, or whose answer did not show (both are properties: `log.lines()` throws);
`log.clear()` forgets the entries so far, and `log.stop()` stops listening.
`requestLog(client, console.log)` prints each line instead of keeping it.

```ts fragment
const log = requestLog(client);
await mutation.deleteComment({ id }, { refetch: ['Comment'] });
expect(log.sent).toEqual([
  'mutation deleteComment',
  'query IssueQuery (mutation: deleteComment) after 1',
  'page IssueComments_feedPagesQuery (consistency: next parameter changed) after 2',
]);
```

| Reason | What started it (`cause.name`) | What to change |
| --- | --- | --- |
| `mount` | A component, hook or live query mounted (the operation), a component's `startSubscription()` too | Lift the query to a parent that stays mounted, or use `keepPrevious` |
| `arguments` | Its variables changed (`cause.variables` names them) | Keep the arguments stable: avoid a new object or `Date.now()` on each render |
| `client` | The client of a `connect(signal)` changed (sign-in, another account): a live query or `api.watch` asks the new one (the operation) | Nothing: a new session has none of the last one's data; `api.preload` on sign-in starts it sooner |
| `call` | The code called it: `api.fetch`, `api.query`, `api.preload`, a mutation or `api.subscription` | Call it less often, or read the data from a query that has it |
| `refetch` | `refetch()`, a boundary's retry or `pollInterval` (`refetch`, `retry`, `poll`) | Remove the call, or use a longer `pollInterval` |
| `mutation` | A mutation's answer: its `refetch` option, the lists it changed, or the cache asking for the types it returned (the mutation; `cause.types` when the cache asked, and `cause.rule` why, in `nogql print`'s words: `list of Ticket`, `link to Ticket from Notification`, `reads Ticket.timeline(first:)`, `refetch: ['Ticket'] names Ticket`, `it can hold Ticket` where the cache asked by type alone). The mutation's entry lists in `skipped` the mounted queries the cache would have asked and its result patched in full (`rule: 'patched'`), those its `refetch` left alone (`refetch: false`), and those of a type the result can hold but this answer names none of (`the result names no Member`) | Narrow its `refetch` option, or return the changed fields so that the cache updates them |
| `subscription` | A subscription event's `refetch` option (the subscription) | Narrow that option |
| `page` | `loadMore()` (the feed; `cause.param` is the page parameter) | Load fewer pages, or larger ones |
| `consistency` | A feed asked for a page again so its pages stay one list (`cause.rule`: `page one changed`, `next parameter changed`, `order` or `overlap`) | Keep page one's items stable, for example with a mutation that updates fields instead of the list |
| `stale` | Data older than an optimistic patch, `cache-and-network` asking the network after the cache answered, an answer Graphcache lost to a mutation asked again, a query Graphcache asked again and dropped, or urql's `ssrExchange` (`staleWhileRevalidate`) refreshing data the server rendered (`patch`, `cache-and-network`, `empty`, `dropped`, `restored`) | Use `cache-first` where data shown from the cache is fine; for `empty`, avoid sending the query while a mutation runs; for `dropped`, select in the other query what this one reads of the object; drop `staleWhileRevalidate` where the server's data is fresh enough |
| `cache` | urql's cache asked again by itself, and nogql cannot tell which answer made it ask | Look at the cache: Graphcache's `updates`, `keys` and schema, or the document cache's types |

## Coming from urql and Graphcache

nogql runs on urql: the `Client`, its exchanges and `Provider` are yours. What changes is
how the cache learns about a mutation.

- **Instead of `cache.invalidate` and `updates`**: what follows is urql's document cache
  (`cacheExchange` from `@urql/core`). Every query carries the object types its response
  can contain, so a mutation that returns a `Todo` refetches every query and loaded page
  that can contain one in a list, also a list that was empty; a mounted query that only
  holds that `Todo` by key, with every field it reads in the result, is patched instead
  ([the cache](#the-cache)). `nogql print` lists each operation's
  `# typenames`. A mutation that returns a scalar (`deleteTodo: Boolean`) names what it
  changed: `{ remove: todo }`, or `{ refetch: ['Todo'] }`; `refetch: false` sends
  nothing more. For anything else, `refetch(query)` where the query starts, and
  `optimistic` and `insert` for what should show before the server answers.
- **Graphcache keeps working**: every selection has its key fields, so a mutation result
  updates the objects it returns, and its `updates`, `optimistic` and `resolvers` configs
  apply as before. It does not refetch by type: a list it does not update (an added or
  removed item) needs `insert`/`remove`, `updates` or `refetch()`. A count or a list on a parent object
  (`viewer.openCount`) refreshes only when the mutation's result selects it or a
  [`patch`](#objects-the-result-does-not-return-patch) writes it (the patch's queries are asked
  again with either cache).
- **`relayPagination()` and `startPages()` do not combine**: Graphcache answers each
  page's query with every page merged, so the pages `startPages()` chains by their cursors
  no longer hold what it asked for. Use `startPages()` on a field without
  `relayPagination()`, and drop that field's resolver when moving a feed over.
- **A request already on its way**: urql sends no query of a query and variables it has on
  its way; whoever asks again gets that request's answer. nogql keeps that, except where the
  answer would predate a mutation: a mutation's refetch is sent also while a request from
  before it is on its way (urql 6.0.4 would drop it: nogql asks urql for the key once with
  `cache-first`, which lets go of it, and then sends the `network-only` ask), and
  `refetch(query)` and `api.fetch()` take a request on its way only when it was sent after this
  client's last mutation. Requests on their way are told apart one by one: an older answer
  that comes first leaves the newer request shareable, and with `afterCacheExchange()` an
  older answer that comes after a newer one is dropped (`superseded`).
- **Refetching by type costs one request per loaded page**: a feed with 20 pages loaded
  sends 20 requests after each mutation that returns its type. Keep
  feeds that grow long on fields a frequent mutation does not return, or use Graphcache
  for them, which updates objects in place without requests.
- **Key fields** are one list for every type: `keyFields: ['id']` by default. A type keyed
  by another field adds it to the list (`['id', 'slug']`: each type selects the names it
  has), and `keyFields: false` selects only what the code reads (Graphcache then warns
  about objects without a key). There is no per-type setting yet. The generated
  `graphql.cache.ts` gives Graphcache the same `keys` ([the cache](#the-cache)): drop the
  hand-written `() => null` lines.
- **Interfaces and unions**: the generated `graphql.cache.ts` gives Graphcache their
  `possibleTypes`, so it matches fragments on them without guessing ("Heuristic Fragment
  Matching"). With `graphcache: 'schema'` it has the whole schema, and also answers a query
  it has only in part (a nullable field it lacks is `null`); nogql shows that only to a
  query with `partial: true` (see [The cache](#the-cache)).
- **A query sent while a mutation runs**: Graphcache (9.0.3) answers it with `null` data
  and no error when the response comes after the mutation's, the mutation returns an
  object and the cache has the same field with other arguments; it keeps nothing of the
  response and does not ask again. nogql shows such an answer as loading, not as a
  failure, and asks the network once more when no mutation runs (reason `stale`, cause
  `empty`); an answer to that request without data fails. A mutation the app sends with
  `client.mutation` counts as running too, until its result or until the app lets go of it.
- **A query another query's answer left without its data**: when an answer moves what a
  query reads to an object whose fields the cache lacks, Graphcache (9.0.3) asks the query
  again by itself, and in the pass of a query's answer it drops that ask when the read
  misses: nothing is sent, and urql has already handed the last result out again as stale,
  so its readers would wait for good. nogql sees what the cache forwards through an exchange
  of its own right after the cache, `afterCacheExchange()` (`connect(options)` puts it there
  by itself; a client you make takes one line, below). When the cache asks a query again,
  someone reads it, and by the end of that dispatch the ask has no result, the exchange did
  not see the cache forward it and nothing of its key is on its way, nogql asks the query
  once, `network-only` (reason `stale`, cause `dropped`; the log marks the cache's ask
  `cancelled`, "the cache sent nothing: asked as #n"). Every such drop is asked, also a
  second one minutes later and one after an ask that failed, with two exceptions: not while a
  mutation is on its way (the cache sends what its optimistic data held back once it
  settles), and not for two queries whose answers undo each other's data (the drop comes in
  the dispatch caused by the answer nogql asked for, of a query whose own last answer came
  from such an ask too): development names the loop, the log marks the ask `cancelled`
  ("not asked, two queries undo each other's data"), and the readers keep what they show.
  `context.fetchOptions` stays yours: nogql neither reads nor replaces it. The same exchange,
  with either cache, drops a network answer whose request was sent before the request of an
  answer it passed already for the same query and variables, before the cache stores it: a
  slow refresh from before a mutation that answers after the mutation's refetch did never
  replaces it, on screen or in the cache (the request log's outcome `superseded`).

  ```ts fragment
  import { afterCacheExchange } from '@nogql/runtime';

  exchanges: [cacheExchange({ ...graphcache, updates }), afterCacheExchange(), fetchExchange],
  ```

  Right after the cache: an exchange between them that holds operations (an async
  `mapExchange`, an auth exchange refreshing a token) goes after it. Without it nogql cannot
  see what the cache forwards and asks nothing (the readers wait, as on urql alone); in
  development it says which line to add, once, when a reader still waits on such an ask a
  few seconds later. `nogql init` writes the line into a client it makes, and names the file
  of a Graphcache client of yours that lacks it.

## Coming from Relay

The concepts carry over; most of the API is the code you already write. Relay's
compiler reads GraphQL in your components; nogql's reads your components and writes the
GraphQL.

| Relay | nogql |
| --- | --- |
| `useFragment(graphql\`fragment … on Issue\`, ref)` | A parameter or prop typed `Issue`: what the function reads is its fragment |
| `useLazyLoadQuery` | `startQuery()`, then read fields off it |
| `loadQuery` + `usePreloadedQuery` | `defineQuery()` + `api.preload(definition, arg)` in the route or on hover, `startQuery(definition, arg)` in the component |
| Fragment arguments (`@argumentDefinitions`, `@arguments`) | Props: `<Avatar user={user} size={128} />` specializes the fragment |
| `@refetchable` + `useRefetchableFragment` | `refetch(query)`; new variables are state in the component that starts the query, `keepPrevious: true` and `isStale()` keep the old data on screen |
| `usePaginationFragment` (`@connection`) | `startPages(issue, (issue, after = null) => issue.comments({ first, after }), next)`: page one in the parent's query, later pages through `node(id:)`, the config's `refetch` or `refetchFrom` ([Pagination](#a-list-that-belongs-to-something)) |
| A paginated root query | `startPages((query, after = null) => query.issues({ first, after }), next)` |
| `@include` / `@skip` | `if` and `?:` around reads become `@include` |
| `@alias`, response key clashes | Automatic: the same field with other arguments gets its own response key; narrowing (`node.__typename === 'Issue'`) is a type condition |
| Type refinement on interfaces and unions | `if (actor.__typename === 'Bot')` selects `... on Bot` |
| `commitMutation` / `useMutation` | `startMutation()`, with `useAction()` for pending and error state |
| `optimisticResponse` | `{ optimistic: { ... } }`, also on payload wrappers |
| `@appendEdge`, `@deleteEdge`, `ConnectionHandler` | `insert: { into: feed, value }` and `remove: issue` on the mutation call |
| `useSubscription` + `requestSubscription` | `subscription.issueCommentAdded({ issueId }, reducer)` |
| Suspense, error boundaries | `QueryBoundary` from the generated module, `partial: true`, `errorsOf()` ([Errors](#errors)) |
| `@required(action: THROW)` | A null check where you read it: `if (!issue.author) throw ...`; nothing bubbles a null to the parent fragment, and there is no `LOG` |
| Store updaters (`updater`, `commitLocalUpdate`) | Per call, by what changes: the result updates the objects it returns; `patch` writes objects it does not return and the root's own values ([`patch`](#objects-the-result-does-not-return-patch)); `insert` / `remove` change lists; `api.accept(result)` takes a result that came from elsewhere (a server action); data without a key is refetched. With Graphcache, its `updates` config keeps working beside these |
| Client-only fields, client schema extensions, Relay Resolvers | Derived values are functions of the data (`label(issue: Pick<Issue, 'number' \| 'closed'>)`), and the app's own state (a selection, drafts, objects not saved yet) lives in React state, a context or a signal, keyed by the data's ids ([Client state](#client-state)) |
| `@defer` / `@stream` | `@defer`: `<Later>` around the components that may come later ([A slow part of a page](#a-slow-part-of-a-page)); `@stream`: none, a list that arrives in pieces is a feed ([A part that may come later](#a-part-that-may-come-later)) |
| Persisted queries | `persisted: true` ([Persisted operations](#persisted-operations)) |
| `relay-test-utils` `MockPayloadGenerator` | `mock()` from `@nogql/runtime/testing` ([Testing](#testing)) |

## Persisted operations

Every operation has a stable id (SHA-256 of its document), sent to urql as
`documentId`. The same reads always produce the same document and id. Documents select
`__typename` in every selection set below the root, inline fragments included, as urql
adds it there: urql's formatting leaves them as they are, so a server gets the text that
the manifest has. (Adding it to inline fragments changed the ids of operations that have
them, once.) The compiled module holds the text urql sends, byte for byte, and the
manifest's text and the id are of those bytes: urql prints a document again before sending
it, with one line break between definitions and none at the end, a line break before each
string value, and a field's arguments on lines of their own past 80 characters, so the
compiler emits that form (`nogql print` shows the readable one). A server that checks that a
text hashes to its id (automatic persisted queries) accepts it, by GET or POST, with the
document cache or Graphcache. (This changed every id once.)

While the documents are kept, urql sends the text and no id: its fetch body carries
`documentId` only when the document has no text, and its development build rejects such a
document. To send ids in development, use `@urql/exchange-persisted` with
`generateHash: persistedHash` (below), which sends the id and, when the server does not
know it, the text. With
`persisted` set, builds and `nogql persist` write the `{ id: document }` manifest for
your server. `stripDocuments` removes the query text from the compiled modules, so
clients send ids only, for queries, mutations and subscriptions alike (urql sends a
`documentId` and no `query`):

| `stripDocuments` | Vite dev server | Production build | Development build |
| --- | --- | --- | --- |
| `false` (default) | kept | kept | kept |
| `'production'` | kept | stripped | kept |
| `true` | kept | stripped | stripped |

A build is a production build when Vite's `isProduction` is true (`vite build`, which
sets `NODE_ENV=production` unless it is set to something else; SSR builds included);
with `@nogql/unplugin` when the `production` option, webpack's or Rspack's `mode`,
esbuild's `define` of `process.env.NODE_ENV` or else `NODE_ENV` says so; for
`nogql transform` when `NODE_ENV` is `production`. A stripped operation only runs where
`NODE_ENV` is `production`: urql's development build checks each operation against its
document, so the runtime throws there, naming `NODE_ENV` and the fix. Prefer
`'production'`.

The manifest is every operation of the project, `{ id: document }` ordered by operation
name, the same file byte for byte whichever tool writes it: `nogql persist`, and each
build (Vite, Rollup, Rolldown, esbuild, webpack, Rspack, both `next build` bundlers) when
it ends without errors, operations of modules it does not bundle included (but for a
module with an error, which `nogql persist` refuses). It goes to
`persisted.manifest`. When that path is inside the build's output
directory or inside Vite's `public/`, Vite, Rollup and Rolldown emit it into the output as
an asset instead (at the same path relative to it, in SSR builds too); esbuild and webpack
write it to the path. A dev server never writes it: Vite's writes no manifest (it keeps
the documents), and `next dev` writes its own, which follows the code as you edit it, to
`<distDir>/nogql/persisted-operations.json`; `next build` writes that file too. So a
server reads the manifest of the build that is running from
`process.env.NOGQL_MANIFEST`, which `withNogql` sets to that path (relative to the
project directory, where `next dev` and `next start` run):

```ts fragment
// app/graphql/route.ts: answers operations sent by id from the build's own manifest
import { readFileSync } from 'node:fs';

export async function POST(request: Request) {
  const { documentId, query, variables } = await request.json();
  // Read per request: `next dev` rewrites it as you edit.
  const manifest: Record<string, string> = JSON.parse(readFileSync(process.env.NOGQL_MANIFEST!, 'utf8'));
  const document = query ?? manifest[documentId];
  if (!document) return Response.json({ errors: [{ message: 'PersistedQueryNotFound' }] });
  return Response.json(await execute(document, variables)); // your GraphQL server
}
```

To send ids while keeping documents for a normalized cache, use
`@urql/exchange-persisted` with `generateHash: persistedHash`. With
`fragmentArguments: 'native'` the id is the native document's, so a server must serve it
from the manifest: one that registers the text a client sends on a miss would get the
inline document under it.

## The CLI

```
nogql init [--agents]            config, codegen, the Vite plugin, the first component; --schema <url>: introspect
                                 (--header "Name: value"); --dry-run; --agents writes the agent guide into AGENTS.md
nogql codegen [--check]          generate the schema module (and graphql.cache.ts with Graphcache), and the
                                 operations snapshot when the project keeps one (--snapshot: the first time);
                                 --check: exit 1 when a generated file is out of date, writing nothing
nogql diff [--base <ref>]        what a change costs: the operations against the base's snapshot, most expensive
                                 first; --markdown, --json, --fail-on <kinds>
nogql check [files...]           analyze the project, or the given modules, what their queries spread, and the
                                 operations elsewhere their reads are part of (a hook's query); --fix: apply
                                 every diagnostic's fix, say what changed, and exit as the check after it
nogql check --watch              check the project again on every change: prints the diagnostics that changed and a
                                 summary line; --json: one line per check (the envelope plus changed, configError?)
nogql print [files|names...]     the documents: variables, their source expressions, included fragments, and
                                 each fragment as its operations send it; --json --fields: why each field is there;
                                 --fixture <Component>: a mock() to paste
                                 (--type <Name>: an interface or union value printed as that object type)
nogql why <file>:<line>[:<col>]  where the reads on a line or at a position end up, or where the data was lost;
                                 with the conditions each operation fetches it under; --brief: one row per read and
                                 operation (line, column, text, kind, operation, path, when)
nogql persist [file]             write the persisted operations manifest
nogql transform [files...]       compile modules without a bundler plugin: --out-dir <dir>, or --stdout for one
nogql explain [code]             explain a diagnostic and how to fix it
nogql agents [topic]             print the guide for coding agents, or one topic (--topics, --all)
```

`check --watch` follows what a dev server follows (the project's files, files created and
deleted, the tsconfig and what it extends, the schema, the config and what it imports); a
config that does not load is reported and the last one stays (`configError` in `--json`).
Ctrl-C ends it, with exit code 1 when the last check had errors, else 0.

Every command has `--help` with an example. Run it in the package that has the config
and depends on `@nogql/cli`; elsewhere it says where it looked, names the directories below
that have a config, and fails. `--config <file>`
names the config (paths in it resolve against its directory), `--cwd <dir>` the directory
to run in. Diagnostics print with a code frame and the fix:

```
src/errors.ts:7:10 - error NOGQL1001: Cannot tell where "todo" comes from. ...
  |
7 |   return todo.text;
  |          ^^^^
help: Receive the data as a parameter instead of loading it some other way:
        - function Title() {
        ...
```

Data lost once is reported once: when several reads follow from the same lost value (a
context, one library call), NOGQL1001 is at the first, and the others are listed as
related locations, which the same fix resolves.

With `--json`, a command prints exactly one JSON object on stdout, with `durationMs`,
and nothing on stderr unless it failed to run. The exit code is 0 without errors, 1
with errors, 2 for a usage or config problem. A usage or config problem is in the same
envelope: `ok: false`, `operations: []`, `durationMs`, `error` (the message) and one
diagnostic whose `code` is `usage`, `config` or `internal`, with `file` (the config file
of a config problem, else `null`), `range: null` and `related: []`.

```json
{ "version": 1, "ok": false,
  "diagnostics": [{ "code": "NOGQL1002", "severity": "error", "title": "Field with arguments read without calling it",
    "message": "...", "help": "...", "file": "src/App.tsx",
    "range": { "start": { "line": 7, "column": 10, "offset": 123 }, "end": { "line": 7, "column": 23, "offset": 136 } },
    "related": [],
    "fix": { "description": "Call comments() without arguments",
             "edits": [{ "file": "src/App.tsx", "range": { ... }, "text": "()" }] } }],
  "operations": [{ "name": "TodoListQuery", "kind": "query", "id": "dee4...", "file": "src/TodoList.tsx" }],
  "durationMs": 412 }
```

`related` points at a second place involved (the first of two conflicting spreads, the
component that needs an argument); `fix` is present only when the fix is certain.
`print --json` adds `document`, `variables: [{ name, type, expression }]` (the GraphQL
type, and the source expression the value is computed from), `rootFields: [{ responseKey,
field }]` (where each root field's data is in the response: aliased when it has
arguments), `typenames` (the object types the response can contain) and
`fragments: [{ name, file, function, readsFrom?, definition?, merged?, into? }]` to each
operation: who contributes to it, down to the function (`readsFrom` names the hook, or with
`definition` the definition, whose query a caller's reads are merged into, `into` the
operation or fragment a merged fragment's fields landed in). Its `fragments` list each
fragment of the modules asked for as written (`document`)
and as the operations that include it send it (`sent`).
`print --json --fields` adds `fields` to each operation: a row per field its document
selects, `{ path, on, field, when?, because }`. `path` is by response keys and `when` is
as in `why --brief` rows, so the two join on `operation`, `path` and `when`. `because`
lists every reason the field is there, none left out: `read` and `structural` (where:
`file`, `line`, `column`, `text`, `function`, `via` the fragments), `call` (a mutation's or
subscription's root field), `key` (a key field, on every object), `typename`, `cache` (a
keyed object of a mutation's payload), `otherQueries` (what other queries select of its
type), `feed` (the first page of a nested feed, sent with its parent), `entity` (how a
feed's later pages find its entity), `optimistic` (an optimistic value writes it) and
`siteKey` (`site`: the response key is that JSX site's own, because another site reads the
field on that object with other arguments).
A read under a guard the query cannot compute where it starts has `ignoredGuard: { text,
file, line, column, why }` (`local state`, `query data`, `a call`, ...), unless another read
needs the field whatever its guard says. In text, `print` comments each field no read
selected with those reasons (`# key`, `# for the cache`), says
`# N fields are fetched whatever their guard says`, and names the command. With `--fields`
the exit code is about the operations asked for: 0 when they compiled, whatever errors
other modules have (`errors` counts them), 1 when none matches or a module they are built
from (theirs, their fragments') has an error. A guard is reported wherever the read is
followed: in a handler or a `computed` (`in onClick`), around one (`the read is in
onClick`), in a helper; never one the document carries as `@include`, and never a feed's
own `next` function (`hasNextPage ? endCursor : null`). `check <files> --json` adds
`feeds`: operations of other modules that the reads of those files are part of.
`transform --json` adds `files: [{ file, compiled, dependencies, dependents, output?, map? }]`:
`dependencies` are the files a module's output is computed from (what it and the modules
whose reads or fragments its documents hold import, files declaring globals, the schema,
the generated module, the tsconfig), `dependents` the modules whose output its reads, or the
reads of a module importing it, are part of, also those that do not list it yet (a
definition it starts running).

`print`, `why` and `print --fixture` answer from the modules their question can reach,
not the whole project: `print <Name>` analyses the modules whose text can make an
operation name containing it (and reports their diagnostics, as `print <file>` does), and
the operations that include a module's fragments are found by walking up from it (its
importers, the modules its reads are merged into, those its functions are handed to). The
answer is the one the whole project gives. With `--json` they add `scope`: `callers`, or
`project` when the question needed the whole project analysed (a module declaring
globals on the way, a type declared outside the project's modules, a name no module's
text makes, which `print` also says on stderr). A mutation's document under
`mutationResults: 'shared'` selects what every query of the project selects of its
types, so printing one analyses the whole project.

`why --json` returns a `kind`, the `read`, its `landings` (fragment or
operation, type, field, response key and path) and every operation that includes it
with the fragments `via` which it does:

- `read`: selected. At a call site that passes data to a structural type, the fields
  that type names are landings too, marked `structural`.
- `untraced`: an error; `untraced` is the hop the compiler could not follow, and
  `untraced.lost` the expression where the data was lost (a library call, an array
  method it does not follow, a function), as NOGQL1001 names it.
- `structural`: a read on a plain object type (`author.name` with
  `author: { name: string }`); `selectedAt` lists the call sites that pass schema data
  in, and the field each one selects.
- `none`: nothing at the position; `nearest` is the closest read on the line.
- `argument`: an argument expression; `arguments` holds the operation (or fragment), the
  `variable` it becomes with the expression computed where the query starts, or the
  `literal` it was folded into. A read's result lists the arguments at the position too
  (on a whole line: all of its call's), and `--brief` gives each a row of kind `argument`.

Without a column, `why` explains every read on the line, each with the column of its
name; a line without reads lists its `calls` (array methods, functions) and what each
does with schema data. A position anywhere in a read (or in its arguments: inside
`avatar({ size: 24 })` means `avatar`) explains that read. `--brief` gives one row per
read and operation that includes it: `{ line, column, text, kind, operation, path }`,
with `lost` for an untraced read and `when` for a conditional one; agents should start there.
A read behind a guard is fetched only when its `@include` variables hold: each operation
lists them (`conditions` in `--json`: one list per place the field is selected, any of which
fetches it), what each is computed as where the query starts, and where the guard is written,
in the component that starts the query or in the fragment that tests it:

```
$ nogql why src/TodoItem.tsx:18:38
src/TodoItem.tsx:18:38: todo.author
  selects Todo.author in fragment TodoItem_todo (src/TodoItem.tsx) at author
  in query TodoListQuery via TodoItem_todo: data.todos_10fafee0.author
    fetched only when $detailed
      $detailed = !!(detailed), from "showAuthor" (src/TodoItem.tsx:18:8)
```

```
$ nogql why src/TodoItem.tsx:5
src/TodoItem.tsx:5:25: user.avatar
  selects User.avatar in fragment TodoItem_Avatar_user (src/TodoItem.tsx) at avatar_70424ad1
  in subscription LatestTodo_todoAddedSubscription via TodoItem_todo → TodoItem_Avatar_user: data.todoAdded.author.avatar_70424ad1
  in query TodoListQuery via TodoItem_todo → TodoItem_Avatar_user: data.todos_10fafee0.author.avatar_70424ad1

src/TodoItem.tsx:5:57: user.name
  selects User.name in fragment TodoItem_Avatar_user (src/TodoItem.tsx) at name
  in subscription LatestTodo_todoAddedSubscription via TodoItem_todo → TodoItem_Avatar_user: data.todoAdded.author.name
  in query TodoListQuery via TodoItem_todo → TodoItem_Avatar_user: data.todos_10fafee0.author.name
```

## Working with coding agents

Install the [NoGQL application skills](skills/) from your app directory with `npx skills add JoviDeCroock/NoGQL`. Choose [setup](skills/nogql-setup/SKILL.md) when connecting an API, [queries](skills/nogql-query/SKILL.md) or [mutations](skills/nogql-mutation/SKILL.md) when building a screen, and [pagination](skills/nogql-pagination/SKILL.md) for a load-more list. The [server rendering](skills/nogql-server/SKILL.md), [testing](skills/nogql-test/SKILL.md), and [diagnostic](skills/nogql-diagnose/SKILL.md) skills work with the same installed CLI.


nogql is built to be driven by an agent that edits code, runs a command and fixes what it says. Run each command in the package that has `nogql.config.*`.

- `nogql init --agents` writes the guide into `AGENTS.md` between markers that carry its version; `nogql check` notes once when they hold another version's.
- `nogql agents` prints the guide (mental model, argument rules, the [patterns](#patterns), workflow, every diagnostic), to pipe into `CLAUDE.md`; it starts with an index of topics.
- `nogql agents <topic>` prints one, from the installed version so always current: `server-components`, `auth`, `pagination`, `mutations`, `client-state`, `testing`, `later-parts`, `costs`; a task's name finds its topic too (`sign-in`, `load-more`, `defer`).
- `nogql agents --topics` lists them, one line each with what goes wrong without it; `--all` prints the guide and every topic.
- `nogql check --json` names the topics of what the checked files use (`topics`, and each diagnostic's `topic`); the text form ends with the commands to print them.
- The loop: edit; `nogql check <changed files> --json`; apply `fix.edits` (`--fix` applies all) or follow `help` until exit code 0; verify with `nogql print` and `nogql why`; then `nogql codegen` and `nogql diff`, whose cost lines (a new request, `per item of`, a mutation's response) go in the summary of the work.

## What is an error, and how to fix it

Each of these would otherwise be a field that is silently missing, or a document the
server rejects. `nogql explain <code>` prints the reasoning and a before/after recipe for
each cause; `nogql check --json` names the one that fits (`recipe.id`).

| Code | Error | Fix |
| --- | --- | --- |
| NOGQL1001 | Read cannot be traced to a query | Take the data as a parameter, or read it from `startQuery()` |
| NOGQL1002 | Field with arguments read without calling it | Call it: `todo.comments({ first: 2 })`, or `todo.comments()` when no argument is required |
| NOGQL1003 | Arguments are not an object literal | Write `query.todos({ limit: 10 })`, or pass (or spread, or pick with `?:`) a value typed with only the field's arguments (`query.todos(filter)`, `filter: { limit: number }`), or keep what a call returns in a const before the query starts and pass that (`const args = make(paging)`); spreads (`...base`, `...(big && { offset: 1 })`, `...(big ? { offset: 1 } : {})`, `...(paging ?? {})`) are computed as JavaScript builds the object, a later one winning where it holds the argument; in a fragment, an argument several of them may write is computed by the caller and passed in; the message shows the code to write |
| NOGQL1004 | Argument is not known when the query starts | Compute it from props or state before `startQuery()` and leave what it reads alone until the read (change a copy), or start a second query in a child |
| NOGQL1005 | Value in a fragment is not a fragment argument | Take it as a prop, with a literal default if any |
| NOGQL1007 | Cannot see what is passed to a fragment prop, or what reads it | Pass the data to a function of the project, by its name; call a callback where it is passed in instead of storing it; pass an object literal at the call |
| NOGQL1008 | No GraphQL type for a parameter | Type it with a schema union or interface, or split it |
| NOGQL1009 | Argument is not known when the mutation or subscription is sent | Use values from before the call; read result-dependent data in a follow-up query |
| NOGQL1010 | Mutation or subscription field is not called directly | Call `mutation.addTodo(...)` where it is used; wrap it in a function to pass it around |
| NOGQL1011 | Required fragment argument is not passed | Pass the prop, or give it a literal default |
| NOGQL1012 | Fragment argument value is not known when the query starts | Pass a literal or a prop, after any `{...spread}`; when a helper of the module starts the query, start it in the component; under a definition, make the value part of its argument and read the field there |
| NOGQL1013 | Computed key on schema data does not name a field | Type the key as the field names it can be (`'text' \| 'done'`), or read the field by name |
| NOGQL1014 | Two field reads get the same response key | Read one of them from its own query, in a child component |
| NOGQL1015 | Query argument is guarded by something not known when the query starts | Guard it with values known before `startQuery()`, or pass the value to a child that starts its own query |
| NOGQL1016 | Field with arguments read as a plain property through a structural type | Call the field where the data is and pass the result |
| NOGQL1017 | Structural type nests deeper than the compiler follows | Take the schema type itself, or use a type that stops nesting |
| NOGQL1018 | Callback or component passed by reference could get data from anywhere | Pass the callback to a function of the project, or make an out-of-sight callee generic (`<T>`); type the callback's parameter with the fields it reads (`Pick<Todo, 'id'>`); render the component where the data is |
| NOGQL1030 | Mutation or subscription field is picked by a key the compiler cannot read | Name the field: `mutation.archiveTodo(...)` |
| NOGQL1031 | Subscription reducer cannot be followed | Pass one reducer function, inline or by name |
| NOGQL1032 | A mutation or subscription call does not have its arguments and options where they go | Arguments object first (none for a field without arguments), then one options object of `context`, `optimistic`, `refetch`, `remove`, `insert`; no spread |
| NOGQL1033 | Two rewrites of the same code overlap | A compiler bug: report it with the code; meanwhile give the inner call a statement of its own |
| NOGQL1040 | Component passes too many props on for the query to follow | Compute the value in the component that starts the query, and render the child that reads it from there |
| NOGQL1055 | Cannot see which function is passed for a callback that gets schema data | Pass a function written here or declared in the project; pass the callback explicitly after a spread; render the component by its name; call the function where its list or object is iterated, or by its key |
| NOGQL1056 | A callback returns data it does not get through its parameters | Return data from the parameters; read the fields in the callback instead |
| NOGQL1060 | `startPages()` is not given two inline functions | Write the page function and the next-parameter function inline in the call |
| NOGQL1061 | An operation is started inside a `startPages()` function | Read the data from the page's query, or start the operation in the component |
| NOGQL1062 | The query root of a page is used other than to read from it | Read the fields in the page function and return them |
| NOGQL1063 | A `startPages()` function has a shape the runtime cannot call | Take `(query, param)` / `(page, param)` and return synchronously |
| NOGQL1064 | The page function reads nothing from its query | Return what the page reads: `query.todos({ limit: 10, offset })` |
| NOGQL1065 | The page parameter holds schema data | Make it a cursor, an offset or an id |
| NOGQL1066 | `refetch()` is not given what `startQuery()` or `startPages()` returned | Refetch where the query starts; pass an `onRefresh` callback to children |
| NOGQL1070 | The optimistic value, remove or insert is not written where the compiler can read it | Write the value in the call as a literal or a condition between literals (`c ? { ... } : null`), its fields one by one; options with plain names, spread only without `optimistic`, `remove`, `insert` |
| NOGQL1071 | An object in the optimistic value has no key fields | Write its `id`; write a payload wrapper only as the path to the keyed objects inside it; show a created object with `insert: { into, value }` |
| NOGQL1072 | The optimistic value does not say which type its object is | Write `__typename: 'Todo'`, a string literal of a type the field can return |
| NOGQL1073 | A field with arguments is in the optimistic value | Leave it out; it updates when the mutation returns |
| NOGQL1074 | The optimistic value writes a list of objects, or one of objects without key fields | Write it from the list itself to remove or reorder (`todo.labels.filter(...)`), insert a new object with `insert`, or leave it out (a list of scalars can be written; one of objects without key fields cannot) |
| NOGQL1075 | The optimistic value names a field the result does not have | Write fields of the object the mutation returns |
| NOGQL1085 | A field is read on schema data that cannot have it | Check `__typename` on a value that can be several types; read the field where the schema has it |
| NOGQL1090 | A definition is not a module-level const with an inline callback | `export const todo = defineQuery((query, id: string) => query.todo({ id }))` at the top of a module; pass what changes as the argument |
| NOGQL1091 | A definition takes more than one argument | Pass one object: `(query, { owner, name }: { owner: string; name: string }) => ...` |
| NOGQL1092 | A definition reads something other than its argument and module constants | Make the value (state, a signal) part of the argument and pass it where the definition runs |
| NOGQL1093 | An operation is started inside a definition or `api.query()`, there or in a function of the module it calls | Read the data from the query root it is given |
| NOGQL1094 | Two definitions are the same query (warning) | Import the one that exists and run it; never write the query twice |
| NOGQL1095 | A definition is run without its name | Pass the definition by its name (declared or imported) to `startQuery`, `api.fetch` and `api.watch` |
| NOGQL1096 | Schema data is serialized without reading its fields (warning) | Send the fields you mean (`todos.map((t) => ({ text: t.text }))`), or pass it where it is typed with them |
| NOGQL1097 | `api.query()` is not given an inline function of the query root | Write `api.query((query) => query.todos({ limit }))`, capturing the values it needs |
| NOGQL1098 | The listener of `api.watch()` is not written inline | Write `(state) => ...` in the call |
| NOGQL1099 | A subscription of `connect(client)` is not read with `for await` | Loop over the events: `for await (const event of api.subscription.field())` |
| NOGQL1100 | `errorsOf()` is given a query not started with `partial: true` | Start it with `startQuery({ partial: true })`, or handle the error in a `QueryBoundary` |
| NOGQL1101 | A guard around a root field cannot be decided when the query starts (warning) | Compute the condition into a `const` before `startQuery()` |
| NOGQL1102 | `startQuery()` is called in a function that is neither a component nor a hook (warning) | Name the function `use...` and call it while rendering; outside of rendering use `defineQuery()` and `connect()` |
| NOGQL1110 | A plain object passed to a component that reads fields with arguments | Wrap the fixture in `mock()` from `@nogql/runtime/testing` |
| NOGQL1120 | A method of `connect(client)` is taken off it instead of called on it | Call it on the object: `api.fetch(definition, arg)`, not `const { fetch } = api` |
| NOGQL1125 | The optimistic value of a mutation that returns no object is not a typed patch | Write `{ __typename: 'Todo', id, ...fields }`, a list of those, or `xs.map((x) => ({ __typename: 'Todo' as const, id: x.id, ... }))` |
| NOGQL1126 | `remove` does not name an object, or `remove.from` is not a feed | Pass the object from the query, or `{ __typename: 'Todo', id }`; `from` names what `startPages()` returned; a type without key fields cannot be removed |
| NOGQL1127 | `insert.into` is not a list of a query | Write the field read (`query.todos({ limit })`, `todo.comments({ first })`), the feed, or the list a definition returns as `startQuery()`/`api.live()` handed it out, not an array made in code or a list of an object without key fields |
| NOGQL1128 | The arguments of `insert.into` do not trace to a query | Name the list the way the component's query reads it, without function calls |
| NOGQL1129 | `insert.value` is not an object of the list, or lacks a field the list reads | An object literal with key fields (`id: temporaryId()`) and every field the list's items read (`null` / `[]` for none yet); lists as `[]`, literals or `xs.map(...)`; query data that selects what the list reads |
| NOGQL1135 | A value every query computes for itself is not exported | Export the const, signal, context or class (for a static) from its module |
| NOGQL1136 | A context read is not of a module-level context | Create it once at the top of a module: `export const Ctx = createContext(...)` |
| NOGQL1137 | A context is provided between the query and a read of it | Provide the context above the component that starts the query, or pass the value as a prop (a reader of a hook's or a context's data: render it outside the provider) |
| NOGQL1138 | A context is read where a query starts outside components | Take the value as a prop, and make it part of the definition's argument |
| NOGQL1139 | Schema data passed through a context cannot be followed | Provide query data (or an object literal or `useMemo` holding it); give the context a `null` default |
| NOGQL1145 | A live query is not bound to a module-level const | `export const todo = api.live(todoQuery, selected)` at module level; with a client per request, use `api.fetch()` or `startQuery()` |
| NOGQL1146 | The argument of a live query is neither a value nor a signal | Pass the signal itself, or `computed(() => ...)` |
| NOGQL1147 | `api.live()` needs `signals: true` | Set `signals: true` in `nogql.config.ts` |
| NOGQL1148 | A live query is handed somewhere the compiler cannot follow | Read `todo.data.value` where it is used; hand on a `computed()` projection of what is needed |
| NOGQL1149 | A field argument computed from the live query that fetches it | Fetch the field with a second definition taking the value as its argument: `api.live(second, computed(() => current.data.value?.tags.length))` |
| NOGQL1150 | A feed definition (`definePages()`) is run for one result, or a definition of one result read page by page | `startPages(feed, arg)`, `api.pages(feed, arg)` for a feed definition; `startQuery`, `api.fetch` for `defineQuery()` |
| NOGQL1160 | Schema data is typed `any` (an annotation, a cast, a parameter that gets it): the fields read from it are not fetched | Leave the annotation or cast out, or type it with the generated type |
| NOGQL1161 | `errorsOf()`, `isStale()` or `refetch()` is given a definition's result that may not be an object, away from where it starts | Call it on the name declared with `startQuery(definition, arg)`, or return an object from the definition |
| NOGQL1185 | A hook in a server component | Put `'use client'` at the top of the module that calls the hook, or `await api.fetch(definition, arg)` in the server component |
| NOGQL1186 | A client made once for every request of a server, or `connect(signal)` in a module the server runs (warning) | Make it per request: `const getApi = cache(() => connect({ url }))`; keep `connect(signal)` in a `'use client'` module |
| NOGQL1270 | A client flagged as the visitor's (`clientComponentsAsVisitor`) made where no visitor is known (warning) | Make it per request where `cookies()` or `headers()` is read, or drop the flag (never on an api with the server's own token) |
| NOGQL1271 | A `'use cache: private'` that runs a definition with a `stale` under 30 s, which Next.js leaves out of every prefetch (note, dev server) | `cacheLife({ stale: 30 })` or more, or keep it fresher on purpose with `// nogql-ignore NOGQL1271` |
| NOGQL1165 | A nested feed's type cannot be read again by its key, and a parent's query reaches it by a path that cannot be replayed (a list, `@include`/`@skip`, an earlier type condition); the message names the step | Add `refetch: { Type: 'field' }` to the config, or `refetchFrom: (query) => query.field({ ... })` to the call |
| NOGQL1166 | `refetchFrom` does not return the type the list belongs to | Return that entity from a root field: `refetchFrom: (query) => query.board({ name: board.name })`, written inline |
| NOGQL1167 | A nested page function captures a value the parent cannot supply | Pass it as a prop or parameter; a list filtered by local state is its own query, `startPages((query, after = null) => …)` |
| NOGQL1168 | A nested feed's page parameter has no literal default | `(author, after: string \| null = null) => ...`, `= 0` for an offset |
| NOGQL1169 | The source of a nested feed is not schema data the function received | Pass a parameter or prop typed with a schema type, data from `startQuery()`, or the query root |
| NOGQL1170 | A nested page function reads data other than its first parameter | Read it outside the page function and pass the value in as a prop |
| NOGQL1171 | The config's `refetch` entry does not fit the schema | Name a Query field that returns the type (not a list) and takes the type's key fields as arguments |
| NOGQL1235 | The source of a nested feed may be null or undefined | Start the feed in a component rendered once the value is there: `{viewer && <Todos user={viewer} />}`, with `startPages(user, …)` in it |
| NOGQL1250 | The installed Graphcache ignores the generated possibleTypes (warning) | Update `@urql/exchange-graphcache` to 8.1 or newer, or set `graphcache: false` |
| NOGQL1276 | An insert into a feed the compiler cannot follow to its `startPages()` is not checked (warning) | Provide the context it is read from where the feed starts, hand the feed down as a prop from the component that starts it, or start it in a hook the component calls |
| NOGQL1175 | Nothing is read from a query (warning) | Read the fields the component shows, hand the data to a component that does, or remove the call |
| NOGQL1245 | `connect()` is given the value of a signal of clients, read once when the module loads | Pass the signal itself: `connect(session)` |
| NOGQL1260 | An import names a file in other case (`./todorow` for `TodoRow.tsx`) | Write the file's name as it is on disk |
| NOGQL1261 | Graphcache with `persisted.stripDocuments` | Keep the documents (`stripDocuments: false`) and send ids with `@urql/exchange-persisted` (`generateHash: persistedHash`) |
| NOGQL1215 | Schema data typed `unknown` is cast back (`todo as Todo`) or narrowed by a type predicate: the cast fetches nothing | Type the parameter with the generated type, or with the fields it reads (`Pick<Todo, 'text'>`) |
| NOGQL1320 | A test reads a field of an app operation's data that the app does not fetch (a test cannot add to what the app fetches) | Start a query in the test, whose document is the test's own, or read the field in the app where that data is shown |
| NOGQL1340 | The operations snapshot is not what the operations are (`nogql check` of the whole project) | Run `nogql codegen` and commit the snapshot with the change, or set `snapshot: false` |
| NOGQL1341 | The config asks for an operations snapshot (`snapshot: true` or a path) that is not there | Run `nogql codegen` and commit the file it writes |
| NOGQL1342 | What a guard the query cannot keep covers (a component, a hook or function given the data, a list, a field with arguments) is fetched whatever it says, for every item of a list it is in (note) | Decide the guard before `startQuery()` (a prop, or state declared before it: `@include`; a `switch` on one as `if` or `?:`), give the part its own query by id, or keep it: `// nogql-ignore NOGQL1342` on the line before |
| NOGQL1343 | A computed key typed so that it can name several fields, one an object or a list, or more than five fields (`todo[k]` with `k: keyof Todo`, also a key passed to a helper, `cell(todo, k)`): each is selected wherever the read is followed, a list for every item | Type the key as the fields it reads (`'text' \| 'done'`), or read each by name |
| NOGQL1344 | A read of schema data inside `<Later>` written in the parent's own code (`{todo.comments().length}`, a prop of a child): it runs before the part arrives | Read it in a component rendered inside `<Later>`, given the object |
| NOGQL1345 | A `<Later>` that defers nothing: no component inside it is given query data, or every field its components read is read outside it too (warning) | Put the component that reads the slow fields inside `<Later>`, or use `QueryBoundary` |
| NOGQL1346 | A part of a mutation's or a subscription's result (it comes whole), or a value computed inside `<Later>` that it cannot be handed | Render the component outside `<Later>` (it comes with the result), or give the slow part a query of its own |
| NOGQL1347 | `<Later>` with a schema that does not declare `@defer` | `later: 'defer'` in the config if the server answers it; else give the slow part a query of its own |
| NOGQL1348 | `startQuery(todo)` that cannot ask the object again by its key: no `node(id:)` and no `refetch` for the type, no key at all, in a list's callback, an object it cannot follow | the config's `refetch: { Board: 'board' }`; read it from the object itself; a component per item; pass the object the component is given |
| NOGQL1349 | A note: `startQuery(todo)` in a component rendered for every item of a list with no guard, a request per item | render it behind a guard; read `todo` itself (one request with the list); or keep it with `// nogql-ignore NOGQL1349` |
| NOGQL1350 | A member read off the promise a mutation's call returns (`mutation.addTodo(...).author`, `const { author } = mutation.addTodo(...)`): undefined whatever is selected | Await the call first, `(await mutation.addTodo(...)).author`, or take it in `.then((todo) => todo.author)` |
| NOGQL2001 | Two operations or fragments have the same name, or two parts of one document (`<Later>`) the same label | Rename a function or file |
| NOGQL2002 | Fragment spreads itself | Start a query per level, passing the id down |
| NOGQL2003 | The generated document is not valid GraphQL | At a read: read it as the help says (a field with a different type on each union member). At the operation: a compiler bug, `nogql print` it and report it |
| NOGQL2004 | Spread fragment was not found | Include the module in `tsconfig.json`; when the message says it is in the project, report a compiler bug |
| NOGQL2005 | One field read with two sets of arguments on one object | Read the field where both are rendered and pass the value, pass the same values, or move one to its own query |

## Not built yet

- **`@stream`**: a list whose items arrive one by one in one response; a list that arrives in
  pieces is a feed ([A part that may come later](#a-part-that-may-come-later)). `@defer` is
  `<Later>` ([A slow part of a page](#a-slow-part-of-a-page)), in a query's data, a feed's rows
  and `api.live()` data; a mutation's or a subscription's result comes whole (NOGQL1346).
- **Loading earlier pages** (`loadPrevious`), and polling a feed.
- **`<Hydrate>` for Preact**: streaming what a server fetched into a Preact app (it renders
  on the server with urql's `ssrExchange`, see [Server components](#server-components)).

## Examples

In the order to read them; each README is a guided reading of ten minutes: the files to open
first, the query the compiler wrote from them, and a `nogql why`.

| Example | What you learn there |
| --- | --- |
| [`examples/countries`](examples/countries/README.md) | The smallest: one screen, a hook that owns a query, an input-object filter built from its arguments, `keepPrevious`; one fixture-client test and one recorded test (React, the public Countries API) |
| [`examples/pokedex`](examples/pokedex/README.md) | A feed by offset loaded as you scroll, fragment components on every item, aggregates, ids kept in state and found in the data (the team), Graphcache as a second client setup (React, PokéAPI's Hasura schema) |
| [`examples/rick-and-morty`](examples/rick-and-morty/README.md) | Filters in signals, a feed definition by page number held as signals (`api.live`) and loaded at the end of the list, a query held as signals preloaded on hover, `mockLive` in a test (Preact, the Rick and Morty API) |
| [`examples/todos`](examples/todos/README.md) | Mutations: an optimistic insert, a delete, a typed patch of many objects and of a count no mutation returns, a conditional value; a subscription, a polling feed, data through context, a list that belongs to an object, server rendering and persisted operations (React, an in-page server) |
| [`examples/preact`](examples/preact/README.md) | Props that drive a fragment (fragment arguments), a payload wrapper's optimistic value, one definition for components and a plain function (Preact) |
| [`examples/next`](examples/next/README.md) | Server components that fetch and pass data down, `<Hydrate>`, client components reading the same query live, a server action whose result `api.accept` applies, a streamed boundary, tests of a hydrated page on the fixture client (Next.js app router) |
| [`examples/session`](examples/session/README.md) | Sign-in and sign-out with `connect(signal)`: a client per token, a live query and components that follow it, a switch while data is on screen and a mutation on its way; one test per rule of the README, with `requestLog` saying `client` (Preact, `signals: true`, an in-page server with two users) |
| [`examples/adopt-urql`](examples/adopt-urql/README.md) | An urql app with one screen moved to NoGQL: two `useQuery` screens and one NoGQL screen on the app's client, the screen before and after, a mutation from each side, on the document cache and Graphcache; TypeScript 5.9 (React, an in-page server) |
| [`examples/worker`](examples/worker/README.md) | No components: `api.query`, `fetch`, `preload`, `watch`, a mutation and a subscription with `for await`, in a script (`@nogql/runtime`) |

The first three run against public APIs that need no key; their tests replay recorded responses.

### Feature index

Where each feature of this README is shown, by file:

| Feature | Example file |
| --- | --- |
| A hook that owns a query, an input object built from arguments | [countries/src/useCountries.ts](examples/countries/src/useCountries.ts#L1-L10) |
| Fragment components | [countries/src/CountryRow.tsx](examples/countries/src/CountryRow.tsx#L4-L12), [pokedex/src/PokemonCard.tsx](examples/pokedex/src/PokemonCard.tsx#L12-L25), [todos/src/TodoItem.tsx](examples/todos/src/TodoItem.tsx#L11-L31) |
| Fragment arguments (props that drive a fragment) | [preact/src/TodoList.tsx](examples/preact/src/TodoList.tsx#L15-L19), [preact/src/TodoItem.tsx](examples/preact/src/TodoItem.tsx#L3-L24) |
| Preact signals as arguments | [rick-and-morty/src/queries.ts](examples/rick-and-morty/src/queries.ts#L18-L26) |
| Data through context | [todos/src/TodoList.tsx](examples/todos/src/TodoList.tsx#L38), [todos/src/TodoItem.tsx](examples/todos/src/TodoItem.tsx#L13) |
| Keep ids in state, find the objects in the data (pattern 3) | [pokedex/src/App.tsx](examples/pokedex/src/App.tsx#L13-L18), [pokedex/src/Team.tsx](examples/pokedex/src/Team.tsx#L5-L6) |
| A subscription, its latest event and a reducer | [todos/src/LatestTodo.tsx](examples/todos/src/LatestTodo.tsx#L4-L17) |
| Pending state: `useAction` | [next/src/app/todos/[id]/LiveStatus.tsx](examples/next/src/app/todos/[id]/LiveStatus.tsx#L13-L17) |
| Optimistic value of the object a mutation returns, between two literals | [todos/src/TodoItem.tsx](examples/todos/src/TodoItem.tsx#L23), [next/src/app/todos/[id]/LiveStatus.tsx](examples/next/src/app/todos/[id]/LiveStatus.tsx#L14) |
| Optimistic value through a payload wrapper | [preact/src/TodoItem.tsx](examples/preact/src/TodoItem.tsx#L14) |
| A mutation's `userErrors` read from a payload wrapper, shown next to the field | [session/src/Notes.tsx](examples/session/src/Notes.tsx#L16-L23), [session/test/Notes.test.tsx](examples/session/test/Notes.test.tsx) |
| A typed patch of many objects (a scalar result) | [todos/src/TodoList.tsx](examples/todos/src/TodoList.tsx#L71-L80) |
| `patch` of a value no mutation returns (the root's `openCount`), asked again on success | [todos/src/TodoList.tsx](examples/todos/src/TodoList.tsx#L77), [todos/test/App.test.tsx](examples/todos/test/App.test.tsx#L86-L113) |
| `insert` carrying a list and query data, `remove` | [todos/src/TodoList.tsx](examples/todos/src/TodoList.tsx#L28-L31), [todos/src/TodoList.tsx](examples/todos/src/TodoList.tsx#L52) |
| A server action's result applied with `api.accept` | [next/src/app/actions.ts](examples/next/src/app/actions.ts#L10-L14), [next/src/app/todos/[id]/LiveStatus.tsx](examples/next/src/app/todos/[id]/LiveStatus.tsx#L17) |
| Graphcache with the generated options | [pokedex/src/client.ts](examples/pokedex/src/client.ts#L11-L14) |
| `refetch(query)`, `refetch(feed)` | [todos/src/TodoList.tsx](examples/todos/src/TodoList.tsx#L42), [todos/src/AllTodos.tsx](examples/todos/src/AllTodos.tsx#L49) |
| `QueryBoundary` with Retry | [pokedex/src/Root.tsx](examples/pokedex/src/Root.tsx#L10-L25), [rick-and-morty/src/Root.tsx](examples/rick-and-morty/src/Root.tsx#L10-L24) |
| `feed.error` with a retry | [pokedex/src/PokemonGrid.tsx](examples/pokedex/src/PokemonGrid.tsx#L32-L37), [next/src/app/Feed.tsx](examples/next/src/app/Feed.tsx) |
| Not running a query: a detail pane with nothing picked | [countries/src/CountryDetails.tsx](examples/countries/src/CountryDetails.tsx#L9-L11), [countries/test/App.test.tsx](examples/countries/test/App.test.tsx) |
| A polling feed | [todos/src/AllTodos.tsx](examples/todos/src/AllTodos.tsx#L16-L20) |
| A polling query (`startQuery(definition, { pollInterval })`) | [session/src/Notes.tsx](examples/session/src/Notes.tsx#L12), [session/test/Notes.test.tsx](examples/session/test/Notes.test.tsx) |
| `insert: { into: feed }` and `remove: { from: feed }`, in a polled feed | [todos/src/AllTodos.tsx](examples/todos/src/AllTodos.tsx#L28), [todos/src/AllTodos.tsx](examples/todos/src/AllTodos.tsx#L39), [todos/test/App.test.tsx](examples/todos/test/App.test.tsx) |
| `keepPrevious` | [countries/src/useCountries.ts](examples/countries/src/useCountries.ts#L1-L10), [todos/src/Search.tsx](examples/todos/src/Search.tsx#L5) |
| Request policies | [preact/src/Viewer.tsx](examples/preact/src/Viewer.tsx#L25-L28), [worker/src/report.ts](examples/worker/src/report.ts#L32) |
| A feed by offset, by page number, by cursor | [pokedex/src/usePokedex.ts](examples/pokedex/src/usePokedex.ts#L11-L31), [rick-and-morty/src/queries.ts](examples/rick-and-morty/src/queries.ts#L13-L16), [todos/src/feeds.ts](examples/todos/src/feeds.ts#L8-L11) |
| A list that belongs to something | [todos/src/TodoDetails.tsx](examples/todos/src/TodoDetails.tsx#L30-L46) |
| Queries outside components (definitions, `api.query`, `watch`, `for await`) | [worker/src/report.ts](examples/worker/src/report.ts#L16-L57), [worker/src/queries.ts](examples/worker/src/queries.ts#L3-L7) |
| A part that may come later (no `@defer`): its own query, preloaded with the rest | [todos/src/TodoPage.tsx](examples/todos/src/TodoPage.tsx), [todos/src/pageQueries.ts](examples/todos/src/pageQueries.ts), [todos/test/TodoPage.test.tsx](examples/todos/test/TodoPage.test.tsx) |
| Preloading on hover | [rick-and-morty/src/CharacterCard.tsx](examples/rick-and-morty/src/CharacterCard.tsx#L8), [todos/src/TodoList.tsx](examples/todos/src/TodoList.tsx#L48) |
| Queries and feeds as signals (`api.live`) | [rick-and-morty/src/queries.ts](examples/rick-and-morty/src/queries.ts#L13-L47), [rick-and-morty/src/CharacterList.tsx](examples/rick-and-morty/src/CharacterList.tsx#L9-L46), [rick-and-morty/src/CharacterPage.tsx](examples/rick-and-morty/src/CharacterPage.tsx#L7-L16) |
| Server components and `<Hydrate>` | [next/src/app/todos/[id]/page.tsx](examples/next/src/app/todos/[id]/page.tsx#L12-L33), [next/src/api.ts](examples/next/src/api.ts#L9-L15) |
| Server rendering without a framework | [todos/src/entry-server.tsx](examples/todos/src/entry-server.tsx#L9-L16) |
| Testing: a screen on `mockClient()` with `requestLog` | [countries/test/App.test.tsx](examples/countries/test/App.test.tsx), [pokedex/test/App.test.tsx](examples/pokedex/test/App.test.tsx), [todos/test/App.test.tsx](examples/todos/test/App.test.tsx) |
| Testing: Graphcache on the fixture client | [pokedex/test/App.test.tsx](examples/pokedex/test/App.test.tsx) |
| Testing: `mockLive`, and the app's client set through its signal (`connect(signal)`) | [rick-and-morty/test/App.test.tsx](examples/rick-and-morty/test/App.test.tsx), [rick-and-morty/src/client.ts](examples/rick-and-morty/src/client.ts) |
| Testing: a page with `<Hydrate>` on the fixture client | [next/test/hydrate.test.tsx](examples/next/test/hydrate.test.tsx) |
| Testing: Vitest with the nogql plugin | [countries/vitest.config.ts](examples/countries/vitest.config.ts) |
| Adopting NoGQL in an urql app: one screen moved, on the app's client | [adopt-urql/src/BookDetails.tsx](examples/adopt-urql/src/BookDetails.tsx#L5-L21), [adopt-urql/src/before/BookDetails.tsx](examples/adopt-urql/src/before/BookDetails.tsx), [adopt-urql/test/App.test.tsx](examples/adopt-urql/test/App.test.tsx) |
| Partial data: `partial: true`, a failed field `null`, `errorsOf()` naming it | [todos/src/Team.tsx](examples/todos/src/Team.tsx#L9-L11), [todos/test/Team.test.tsx](examples/todos/test/Team.test.tsx) |
| Persisted operations | [todos/nogql.config.ts](examples/todos/nogql.config.ts), [next/nogql.config.ts](examples/next/nogql.config.ts) |
| Without Vite (`Compiler.transform`) | [worker/test/run.test.ts](examples/worker/test/run.test.ts) |

No example shows yet [values every query can compute](#values-every-query-can-compute) in a
fragment component.

## Packages

| Package | |
| --- | --- |
| `@nogql/compiler` | Schema codegen, analysis, linking and code transform |
| `@nogql/cli` | `nogql init`, `codegen`, `check`, `print`, `why`, `persist`, `transform`, `explain`, `agents` |
| `@nogql/vite-plugin` | Compiles modules in dev (with HMR across fragments and the argument check) and build |
| `@nogql/unplugin` | The same for esbuild, Rollup, Rolldown, webpack and Rspack |
| `@nogql/next` | `withNogql()`: the compiler in Next.js, with Turbopack and webpack |
| `@nogql/runtime` | Runs compiled operations on urql: `@nogql/runtime/react` for React, `@nogql/runtime/preact` for Preact, `@nogql/runtime` without hooks (definitions and `connect`) |

## Development

```sh
pnpm install
pnpm test                               # builds, then runs compiler, CLI, runtime and end-to-end tests
pnpm --filter nogql-example-todos dev   # example app
```

### Running the tests

| Command | Runs |
| --- | --- |
| `pnpm test` | the type check, then every test: before a merge |
| `pnpm test:changed [base]` | the tests a change since `base` (default `origin/main`) can break, after a build: the test files changed, the tests importing a changed module, the tests reading a changed fixture, example, README, guide or doc by path (also through a helper, or by a name they build the path from), and the CLI and config contract tests every time. `--list` prints what it would run, and why; `--audit`, the files a change to which runs no test |
| `pnpm test:compiler` | the compiler's tests (no build needed: they import its sources) |
| `pnpm test:runtime` | the runtime's tests |
| `pnpm test:cli` | a build, then the CLI's tests |
| `pnpm test:plugins` | a build, then the Vite, unplugin and Next plugins' tests |
| `pnpm test:examples` | a build, then the examples' tests |
| `pnpm exec vitest run <file> -t '<name>'` | one file, or one test, from the repository root |

A change to how tests run (a vitest config, a package's `package.json` or tsconfig, the lockfile) concerns every test: `pnpm test:changed` names it, and `pnpm test` is the run for it, as before a merge. The Next end-to-end test (`pnpm --filter nogql-example-next test:e2e`) is not part of `pnpm test`: run it when `packages/next`, the runtime's server or hydration modules, the plugins or `examples/next` change.

**Next to other test runs.** A run takes half the cores (`NOGQL_TEST_WORKERS`: a count, or a share such as `100%` on a machine of one's own), so two or three full runs on one machine each finish. A test's limit is a hang detector, ten times what it takes alone on a quiet machine (`vitest.shared.ts`), and a test whose speed is what it checks counts round trips or its own CPU time, never the time on the clock: a run beside others is slower, not red. On a laptop, keep it awake for a long run (`caffeinate -i -s pnpm test` on macOS): a sleep in the middle of one fails tests that were working.

The [Pracht documentation site](docs/) covers choosing NoGQL, installing with npm, and building a screen against a live API. From the repository root, run `pnpm docs:dev` to read it locally or `pnpm docs:build` to export the site to `docs/dist/client/`.
