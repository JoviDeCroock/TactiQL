# Setup and build

Start with a React app on Vite and your GraphQL schema. If you want to try TactiQL
before connecting an API, [change a field in the Countries example](../../examples/countries/README.md#change-one-row).

## Setup

With Node.js 22.18+ and npm, save `schema.graphql` next to your app’s `package.json`.
Run these commands from that directory.

```sh
npm install @tactiql/runtime @urql/core urql
npm install -D @tactiql/cli @tactiql/compiler @tactiql/vite-plugin
npx --no -- tactiql init
```

`tactiql init` generates `src/graphql.ts`
from your schema, writes `src/QueryRoot.tsx` for loading and retrying, and adds
`tactiql()` to your Vite plugins. If it can’t edit the config, it prints the change to make.

### Render your first query

Save the component that `tactiql init` prints in the file it suggests. The fields
depend on your schema. For example, with the [Todos schema](../../examples/todos/schema.graphql)
you could write a list of the first five todos.

```tsx
// src/TodoList.tsx
import { startQuery } from './graphql';

export function TodoList() {
  const todos = startQuery().todos({ limit: 5 });
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
```

In your React entry point, replace `/graphql` with your endpoint and `TodoList` with
your component. If you already have an urql `Provider`, keep it and put `QueryRoot`
around the component inside it.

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

Check the app and print the query before starting Vite. Substitute the path of your
component in the second command.

```sh
npx --no -- tactiql check
npx --no -- tactiql print src/TodoList.tsx
npm run dev
```

The list asks for `id` and `text`, plus `__typename`. Open the URL Vite prints.
To see how a child component changes this request, continue to [Reading data](queries.md#queries).

### Installation details

To run a commit that is not on npm yet, install from a checkout instead of the two
`npm install` commands above:

```sh
git clone https://github.com/JoviDeCroock/TactiQL.git ../TactiQL   # or use an existing checkout
node ../TactiQL/scripts/install.mjs
```

The installer uses `npx` to run the checkout's pinned pnpm,
builds the packages and installs local tarballs with npm. It reads your `package.json`
and looks for a Vite config to select the integrations for Next.js, Vite or
[other bundlers](#without-vite). It adds
missing urql dependencies for React or Preact and leaves existing versions and TypeScript
alone. Pass `--dry-run` to the installer to see the package list without writing anything.
If you already ran `pnpm install --frozen-lockfile` and `pnpm build` in the checkout,
`--built` uses that build and your installed pnpm.

The installer uses `tar` to check the archives before it writes to your app.
If it reports unexpected build output after you change revisions, move the named
files out of the affected package’s `dist` directory in the TactiQL checkout and
run the installer again. A fresh checkout works too.

For an existing app, check the versions in your lockfile. Use `@urql/core` 6.0.3 or
later in the 6.x series so its types work with GraphQL 17. The React binding uses
React 18 or later and `urql` 5. The Preact binding uses Preact 10.7.2 or later and
`@urql/preact` 5. Earlier Preact versions can leave TypeScript unable to find the
declarations for `preact` and `preact/hooks`.

After an install from a checkout, commit the tarballs in `vendor/tactiql/` with your `package.json` and lockfile. A fresh
`npm ci` then works without the TactiQL checkout. If npm fails, the installer restores
the manifest and lockfile unless something else edited the manifest. Review any changes
from install scripts and run `npm ci` to restore the previous dependencies.

`tactiql init --schema` also takes an SDL file, a saved introspection result in `.json`, or an
endpoint's `<url>` to introspect. Use `--dry-run` to preview changes. For an existing app, see
[Adopting TactiQL in an app that uses urql](adopting.md#adopting-tactiql-in-an-app-that-uses-urql) or
[Coming from Apollo Client](adopting.md#coming-from-apollo-client).

Run `tactiql` in the package that has the config and depends on `@tactiql/cli`, with your package
manager's runner in a form that never downloads a package: `npx --no -- tactiql` (npm),
`pnpm exec tactiql`, `yarn tactiql` or `bunx --no-install tactiql`. Never plain `npx tactiql`: the npm
name `tactiql` belongs to an unrelated package, and where `@tactiql/cli` is not installed (another
folder, before the install, a CI job that skipped it) plain `npx` downloads that package and runs
it. Where the CLI is missing, the forms above stop instead: npm prints "npx canceled due to
missing packages and no YES option", pnpm and yarn 'Command "tactiql" not found', bun "Could not
find an existing 'tactiql' binary to run". `tactiql init` prints its next steps in the form of the
package manager it finds. The same holds for TypeScript's compiler, also the name of an unrelated
package: `npx --no -- tsc`, `pnpm exec tsc`. In a monorepo, run `tactiql` in the app's package, not
the workspace root, where `pnpm exec tactiql` is "command not found" (or
`pnpm --filter <app> exec tactiql ...`).

### Upgrading and deploying

Update the compiler, CLI, runtime and plugins together, to the same version. If you
installed from a checkout, pick a commit there and run the installer again in your app.
Changed tarballs get new names even when the version stays the same. Record the commit
with your change. Run `npx --no -- tactiql codegen` and
review the generated files and [operation changes](costs.md#what-a-change-costs).

In CI, start from a clean checkout of the app. Check the generated files **before**
running a build that can rewrite them. Here’s an example for an app that runs TypeScript as part of its build.

```sh
npm ci
npx --no -- tactiql --version
npx --no -- tactiql codegen --check
npx --no -- tactiql check
npm run build
```

Run the app’s type check separately if the build skips it. Test a production build
against the schema you’ll deploy. If the client sends [persisted ids](#persisted-operations),
load the new manifest on every server before serving new assets. Keep both sets of
ids available for cached clients and open tabs, even if you roll back. To go back,
redeploy the previous app build or restore its tarballs, manifest, lockfile and
generated files together and rebuild with `npm ci` and `npm run build`.

### Configuration

Check that `tactiql.config.ts` points to your schema and that your TypeScript project
includes the generated file. For a Vite project with separate app and tooling configs,
use `tsconfig: 'tsconfig.app.json'`.

```ts
// tactiql.config.ts
import { defineConfig } from '@tactiql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts', // generated; must be included by your tsconfig
});
```

```ts
// vite.config.ts
import tactiql from '@tactiql/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [tactiql(), react()] });
```

Wrap the app in urql's `Provider` (re-exported from `@tactiql/runtime/react`) and render
components that call `startQuery()` under a `QueryBoundary` from the generated module
(`tactiql init` writes `src/QueryRoot.tsx` with one): `Suspense` and an error boundary in one,
which shows a first load that fails, with a retry ([Errors](queries.md#errors)). Subscriptions need
urql's `subscriptionExchange` in the client. When a `Provider` gets a new client,
queries start over and polling on the old client stops. The first load suspends and a failure goes to its boundary,
even with `keepPrevious`. A `QueryBoundary` showing the previous client's error
starts its tree over too. An error on the current client stays until retry.
To clear local component state such as an unsaved draft
when accounts change, also [key the Provider by session](definitions.md#sign-in-and-sign-out-connectsignal).
For Preact, set
`runtime: '@tactiql/runtime/preact'`; it is built on `@urql/preact` and exports the same
functions.

The compiler runs on the TypeScript 7 type checker: the project's `typescript` when it is 7.1
or newer, otherwise `tsrs`, which `@tactiql/compiler` depends on. An app on TypeScript 5 keeps
its TypeScript, its `tsc` and its lint: the generated module and the compiled code
type-check under 5.x. `backend` in the config picks one.

| Config | Default | |
| --- | --- | --- |
| `schema` | | GraphQL SDL file(s), or an introspection result (`.json`: `{ "__schema" }` or `{ "data": { "__schema" } }`, saved with `inputValueDeprecation: true` or its deprecated arguments are missing), alone or with SDL files that `extend` it |
| `output` | `src/graphql.ts` | The generated module you import `startQuery` and types from |
| `tsconfig` | `tsconfig.json` | |
| `backend` | the project's `typescript` 7.1 or newer, else `tsrs` | Type checker to run on |
| `runtime` | `@tactiql/runtime/react` | `@tactiql/runtime/preact`, or a module of your own that exports the same functions and types |
| `scalars` | `{}` | TypeScript types for custom scalars: `{ DateTime: 'string' }`. The generated module exports each as a type of that name (`import type { DateTime } from './graphql'`) |
| `persisted` | off | `true` or `{ manifest, stripDocuments: 'production' \| true \| false }`, see [Persisted operations](#persisted-operations) |
| `optimizeQueries` | `false` | Shorten query documents by combining matching selections. See [Persisted operations](#persisted-operations). |
| `fragmentArguments` | `inline` | `native` also prints the fragment arguments RFC syntax, see [Fragment arguments](queries.md#fragment-arguments) |
| `keyFields` | `['id']` | Selected on every object that has them; `false` to select only what you read |
| `keys` | `{}` | A type's own key fields where `keyFields` does not fit it, `{ Repository: ['nameWithOwner'] }`, or `null` for a type without one, `{ ReactionGroup: null }` ([the cache](mutations.md#the-cache)) |
| `embedKeyless` | `false` | With Graphcache, `true`: the object types without key fields that `keys` does not name are kept inside the object that holds them on purpose, and `tactiql check` stops noting them; one with a field of type `ID` is still noted ([the cache](mutations.md#the-cache)) |
| `signals` | `false` | `true`: the generated module's `connect` comes from `@tactiql/runtime/signals` and has `live()`, see [Queries as signals](definitions.md#queries-as-signals) |
| `serverComponents` | `false` | React server components: a hook in a function the server runs is an error (TACTIQL1185), see [Server components](server.md#server-components); `{ entries: ['src/routes/*.tsx'] }` names more files the framework runs |
| `refetch` | `{}` | How a type is read again by its key for a [list that belongs to it](pagination.md#a-list-that-belongs-to-something): `{ Board: 'board' }` names a Query field that takes the type's key fields; types that implement `Node` use `node(id:)` |
| `mutationResults` | `own` | `own`: a mutation's result selects what its call reads, and what a list with `stableUnder` shows. `shared`: a mutation's result also selects what other queries read of the objects it returns, which spares asking them again and ties its document to those screens ([the cache](mutations.md#the-cache)) |
| `subscriptionResults` | `shared` | `own`: an event selects only what its caller reads. No query is asked again after an event, so other screens keep their old values ([the cache](mutations.md#the-cache)) |
| `tests` | `**/*.{test,spec}.*`, `**/__tests__/**`, `**/__mocks__/**`, `test/**`, `tests/**`, `e2e/**` (folders at the project's root: `src/app/e2e/` is a route), `**/*.stories.*` | Globs of the test modules: what they read of the app's data is checked and never fetched for the app (TACTIQL1320), see [What a test reads](testing.md#what-a-test-reads); `[]` turns that off |
| `snapshot` | kept when `tactiql.operations.graphql` is there | The operations snapshot ([What a change costs](costs.md#what-a-change-costs)): `true`, or a path, keeps it (`tactiql check` fails when it is missing or stale); `false`: none |
| `later` | from the schema | `'defer'`: the server answers `@defer` although its SDL leaves the directive out, so [`<Later>`](later.md#a-slow-part-of-a-page) can ask for a part (the directive counts as declared) |
| `graphcache` | not set: urql's document cache | `true`: the app's client runs on Graphcache, a normalized cache: `graphql.cache.ts` is written for it, and `tactiql print` goes by its rules; `'schema'`: with the whole schema in that file ([the normalized cache](mutations.md#opting-in-to-the-normalized-cache)). Installing Graphcache changes nothing by itself; a module that imports it without this setting is a warning (TACTIQL1251), which `false` turns off |
| `operationDirectives` | `{}` | Directives of the schema sent on every operation, with the arguments to send: `{ inContext: ['country', 'language'] }`. `connect` takes their values as `directives`, and a call its own ([Operation directives](definitions.md#operation-directives)) |
| `diagnostics` | `{}` | Notes and warnings by code: `'off'` leaves one out, `'error'` reports it as an error in the editor, the dev server, the build and `tactiql check` (`{ TACTIQL1372: 'error' }`: a read of a deprecated field fails CI). An error stays an error. For one place, `// tactiql-ignore <code>` on the line before |

Paths in the config resolve against the config file's directory, also when the CLI is
pointed at it with `--config path/to/tactiql.config.ts`.

### Manual installation

To pack the packages yourself, run these commands from the app directory with the
checkout at `../TactiQL` and pnpm 12.21.0 installed:

```sh
pnpm --dir ../TactiQL install --frozen-lockfile
pnpm --dir ../TactiQL build
mkdir -p vendor/tactiql
pnpm --dir ../TactiQL --filter '@tactiql/*' pack --out "$PWD/vendor/tactiql/%s.tgz"
```

Use your app's package manager to add the runtime and the development tools.
For React and Vite with npm:

```sh
npm install ./vendor/tactiql/tactiql-runtime.tgz urql@5 @urql/core@6
npm install -D ./vendor/tactiql/tactiql-cli.tgz ./vendor/tactiql/tactiql-compiler.tgz ./vendor/tactiql/tactiql-vite-plugin.tgz
npx --no -- tactiql init
```

The CLI and plugins depend on `@tactiql/compiler` by version. With pnpm, point
that dependency at the local archive **before** adding the packages. In a
standalone app, add this entry to `pnpm-workspace.yaml` beside `package.json`.

```yaml
overrides:
  '@tactiql/compiler': file:./vendor/tactiql/tactiql-compiler.tgz
```

In a workspace, put the override in the root `pnpm-workspace.yaml`. The path
starts at the workspace root, so for an app in `apps/shop` use
`file:./apps/shop/vendor/tactiql/tactiql-compiler.tgz`. For Next.js, also
override `@tactiql/unplugin` with the path to `tactiql-unplugin.tgz`.

For React and Vite, run these commands from the app directory.

```sh
pnpm add ./vendor/tactiql/tactiql-runtime.tgz urql@5 @urql/core@6
pnpm add -D ./vendor/tactiql/tactiql-cli.tgz ./vendor/tactiql/tactiql-compiler.tgz ./vendor/tactiql/tactiql-vite-plugin.tgz
pnpm exec tactiql init
```

For Yarn Classic or Bun, set the compiler dependency in `package.json` and
use the same `file:` path for its override. Yarn Classic calls the override
`resolutions`. Bun calls it `overrides`. For example, in a Yarn Classic app
with the archives in `vendor/tactiql`, include this entry in `package.json`.

```json
{
  "resolutions": {
    "@tactiql/compiler": "file:vendor/tactiql/tactiql-compiler.tgz"
  }
}
```

Commit the overrides, archives and lockfile together. For a manual upgrade,
pack into a new directory and update the paths in the overrides and
`package.json` together before regenerating the lockfile. This gives each
build its own path even when two builds share a version.

### Without Vite

`@tactiql/unplugin` is the same compiler for esbuild, Rollup, Rolldown, webpack and Rspack.
It generates the schema module when the build starts, compiles the modules, fails the
build on a diagnostic and writes the persisted manifest. Import the entry point for
your bundler so TypeScript only needs that bundler’s types. Each entry point also
exports the types `TactiqlUnpluginOptions` and `BuildOptions`. Import those types
from the same place as the plugin. The package root exposes the full unplugin
instance, whose declarations refer to every bundler unplugin supports.

```ts fragment
// build.mjs
import tactiql from '@tactiql/unplugin/esbuild';
import { build } from 'esbuild';

await build({ entryPoints: ['src/main.tsx'], bundle: true, outdir: 'dist', plugins: [tactiql()] });

// rolldown.config.ts: import tactiql from '@tactiql/unplugin/rolldown'; plugins: [tactiql()]
// (also '@tactiql/unplugin/rollup', '/webpack' and '/rspack')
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
tactiql transform --out-dir build/src           # every module of the project, with source maps
tactiql transform src/App.tsx --stdout          # one module
npx --no -- tsc -p tsconfig.json --noEmit && npx --no -- esbuild build/src/main.tsx --bundle --outdir dist
```

It writes every module of the project under the directory, keeping their paths relative
to the root (to the directory above the root and the project's other modules, when some are
outside it: see [Monorepos](#monorepos)), and writes nothing when there is an error. A compiled TypeScript module
starts with `// @ts-nocheck`: its reads use response keys the generated types do not
name, so type-check the sources, not the output. `tactiql persist` writes the manifest.

### Next.js

Keep `@tactiql/next` in `dependencies`. The source installer does this for you.
`next start` loads your config again on the production server, so the import
below must still work after `npm ci --omit=dev`.

```ts fragment
// next.config.ts
import { withTactiql } from '@tactiql/next';

export default withTactiql({ /* your Next.js config */ });
```

`@tactiql/next` works with Turbopack and webpack.
[Next.js 16](https://nextjs.org/docs/app/guides/upgrading/version-16#turbopack-by-default)
uses Turbopack for `next dev` and `next build` by default. Pass `--webpack` to either
command for webpack. On [Next.js 15](https://nextjs.org/docs/15/app/api-reference/cli/next),
run `next dev` and `next build` for webpack. The flag to opt into Turbopack is
`--turbopack`.

Next.js builds server components and client components as two graphs. A query fetched
by a server component includes the fields its client components read, so both graphs
need the same documents. With webpack, every compiler Next.js makes
shares one tactiql compiler. Turbopack runs `@tactiql/next/loader` in worker processes, one
per core, and they all ask one tactiql compiler process of the build, which starts with the
first module and ends with the build, over a Unix socket in a directory only you can use. A
socket's path takes at most 103 bytes. Where the socket goes, and what the build prints:

| Case | Where the compiler process listens | What the build prints |
| --- | --- | --- |
| Default | A directory `withTactiql` makes in the temporary directory (`TMPDIR`), mode 0700, removed with the build | Nothing |
| `TACTIQL_NEXT_COMPILER_DIR` set | That directory, made (mode 0700) when only its last part is missing | Nothing |
| The socket's path longer than 103 bytes (a long `TMPDIR` or `TACTIQL_NEXT_COMPILER_DIR`) | `/tmp/tactiql-<uid>`, made with mode 0700 | Nothing |
| `TMPDIR` cannot be written in | A directory `withTactiql` makes in `/tmp` | Nothing |
| Neither `TMPDIR` nor `/tmp` can be written in | None: each worker compiles on its own | Once, from `next.config`: `tactiql: the shared compiler of this build cannot start (<why>); each worker compiles with a type checker of its own, and the build uses more memory.` |
| The directory cannot be made (`TACTIQL_NEXT_COMPILER_DIR` whose parent is missing), is a link, belongs to another user or is open to the group or others (mode 0777) | None: each worker compiles on its own | Once: `tactiql: the shared compiler of this build did not start (<why>); this worker compiles with a type checker of its own, and the build uses more memory.`, where `<why>` names the directory and what is wrong with it |
| The socket's path too long, and `/tmp/tactiql-<uid>` cannot be used either | None: each worker compiles on its own | The same line, with the path, its length in bytes, and what is wrong with `/tmp/tactiql-<uid>` |
| Windows | None: each worker compiles on its own | Once: `tactiql: on Windows each worker of Turbopack compiles with a compiler of its own: the shared compiler runs on macOS and Linux.` |
| `TACTIQL_NEXT_SHARED_COMPILER=0` | None: each worker compiles on its own | Nothing |
| The build killed (`SIGKILL`) while its workers run | The compiler process ends with the build, after the compile it is in. A worker that asks after that starts none and compiles nothing, whether the system took it in or, on Linux, a subreaper (`systemd --user`, `tini`, a container's init) | Nothing: the build is gone |

A temporary directory open to others (mode 0777) is fine: the directory `withTactiql` makes in it
is yours alone. The output is the same in every case; compiling on its own costs each worker a
type checker of its own, so the build uses more memory. `TACTIQL_NEXT_SHARED_COMPILER=0` turns the
shared compiler off: every worker compiles on its
own, and the build says nothing of it. A `next dev` killed so that its server goes on running
(a `SIGKILL` of `next dev` itself) leaves the compiler process to that server for a while: it
ends, with its type checker, after a minute in which no worker asked it anything. Both bundlers write the persisted
manifest, with the operations of both graphs: `next build` to `persisted.manifest` and to
`<distDir>/tactiql/persisted-operations.json`, `next dev` to the second only (its path is
`process.env.TACTIQL_MANIFEST`, see [Persisted operations](#persisted-operations)).
Options: `config`, `root` (the directory `next` runs in), `verify` (on in `next dev`) and
`buildManifest` (instead of that path). For the app router, set `serverComponents: true` in the config
([Server components](server.md#server-components)).

A route directory created in the first seconds after a webpack `next dev`
says it is ready can answer 404 until the server restarts, with or without tactiql: more
often on a busy machine, and when Next.js adds the build directory's types to
`tsconfig.json` as it starts (a new `distDir`). Restart `next dev`. It has not been seen
with Turbopack.

If a page keeps serving an old query after a refresh, check whether a change to the
page's text reaches the browser. When even that edit goes missing, restart the dev
server. On a file system that drops events, use webpack with polling. Run
`WATCHPACK_POLLING=500 next dev` on Next.js 15 or
`WATCHPACK_POLLING=500 next dev --webpack` on Next.js 16.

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
- for a subscription, and for a mutation with `mutationResults: 'shared'`, what the project's
  queries select on the types it returns: its document holds those fields, so it changes when
  that list does, whichever module the change is in;
- for a call on a value whose type several modules may implement (`cell.render()`, and
  `query.todo()` on the generated types), every module writing a member of that name, and
  any module that starts writing one (a subclass, an object of that shape): a module that
  never writes a member of that name cannot change what the call runs;
- every module of the project, for a mutation that inserts its result into lists (what
  the lists' readers read is compared with what it writes);
- the schema, the generated module, the tsconfig with what it `extends` (packages in
  `node_modules` included) and the projects it `references` (which say what the
  project's files are and how imports resolve), and `tactiql.config.*` with the project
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
| Vite dev server | module graph; restarts | Modules whose output a change alters are updated with it, files created and deleted included; a restart compiles again. Files it does not watch (a tsconfig in `node_modules` the project extends, a package the project imports that is not installed yet) are polled. The dependency optimizer only bundles `node_modules`, which tactiql does not compile |
| `vite build --watch`, Rolldown, Rollup watch, esbuild `context().watch()` and `context().rebuild()` | transformed modules between builds | The compiler watches the project's files and include directories. Adding, editing or removing a reader can change the operation even when the bundle never imports that reader. |
| Rollup `cache` option | modules of an earlier build | Project modules are compiled again in a new build; `node_modules` stays cached |
| webpack, Rspack (`cache: { type: 'filesystem' }`, persistent cache) | modules in memory and on disk | Each file an output depends on is a loader dependency; a module with operations is not cacheable (it can take reads from a module that only starts running it), and neither is a module whose output depends on what other modules do (the keys its callers pass, a member looked up by name), which a module it was never told of can change |
| Next.js: Turbopack (its file system cache in `next dev` and `next build`), webpack | modules in memory and on disk | Each file an output depends on is a loader dependency; a module with operations, and a module whose output depends on what other modules do, depends on every module of the project and on the directories it is in (`src/**`), so a file created or deleted there (a new route reading a definition, or calling a helper with a key of its own) compiles it again. Each Turbopack worker, and each webpack compilation, first looks at the project's files on disk (modification times, and the directories for files created or deleted) |

On webpack, Rspack and Next, a module whose output depends on what other modules do (its
importers, a member looked up by name) is compiled again at every change; in a typical app
that is every module that reads GraphQL data. Turbopack needs this when `next dev` gets a new
route that hands such a module a key of its own, because no file the module depends on
changes. `next dev` on webpack compiles its server modules again whenever a route comes or
goes. Webpack and Rspack need it when the one module calling such a module moves away and
comes back. Some modules hold their module's name in their code: one that checks a field's
arguments at run time (`verify`, on in `next dev`) names its fragment, and a `<Later>` part's
label starts with it. A file of the same name created or deleted in another directory changes
that name, so such a module is compiled again at every change too.

Rollup's watch mode adds the files and directories it watches to its file watcher again
after every build, and the watcher takes a file it finds in a directory then as one that
was always there: a module created just as a build ends (a branch switch, a generator
writing several files) is watched but not reported, and no build starts for it. Save it
again, or any edit after it, and the build that starts has it: each build compares the
project's files with those tactiql knows, and compiles again a module whose output the new
one changes, also when Rollup holds that module's text unchanged. This is Rollup's own,
for any directory a plugin asks it to watch.

Vite's dev server misses a second save of a module that comes within 50 ms of the first one
its file watcher reported (a formatter writing after the editor; with FSEvents on macOS, or
when polling at an `interval` of 50 or less): it serves the module and its documents as
saved the first time until that file is saved again.

If the file system sends no events, set `server.watch` to
`{ usePolling: true, interval: 100 }` in the Vite config. For the command line, run
`tactiql check --watch --poll`. Polling reads file times repeatedly and can use more
CPU on large projects.

A change of `tactiql.config.*` (or of a module it imports) while a dev server, a watcher or
`tactiql check --watch` runs loads it again, writes the generated module and compiles every
module again. If the edit fails, the watcher reports the error and keeps using the
last config that loaded. If the new config imports a missing file or names a schema
that hasn’t been generated yet, creating that file retries the edit. A different `backend`
takes a restart. The tools that do not follow changes at all: `tactiql check`, `print`,
`why`, `transform` and `persist` without `--watch`, and builds without watch mode, which
read everything when they start.

An import whose case differs from the file's name (`./todorow` for `TodoRow.tsx`) is
TACTIQL1260 rather than corrected: on a case-insensitive volume it works, but the module is
then known by two names, and on a case-sensitive one it does not resolve. The checker
keeps the name it met first, which names the module's fragments, so a dev server or
watcher starts it again when a module that had such an import changes.

`tactiql transform --json` lists each module's `dependencies` (the files above) and
`dependents` for a pipeline that keeps outputs between runs (`tactiql transform --help`). A cache outside these
(a task runner caching a build, a custom transform cache) must key on every source of the
TypeScript project and the schema, not on one module.

### Monorepos

Share packages as source. Each app has its own `tactiql.config.ts`, the generated module lives
in a shared package, and the app reaches the shared libraries through workspace links whose
`exports` point at their `src/` (or through tsconfig `paths`). A component of a shared package
is then part of the app's TypeScript program, and the compiler follows it as it follows the
app's own files.

```text
acme/
  pnpm-workspace.yaml     (or "workspaces" in package.json)
  libs/graphql/           schema.graphql, src/graphql.ts (generated)
  libs/ui/                src/index.ts, src/TodoCard.tsx
  apps/web/               tactiql.config.ts, vite.config.ts, src/
  apps/site/              tactiql.config.ts, next.config.ts, src/
```

```json
{ "name": "@acme/graphql", "exports": { ".": "./src/graphql.ts", "./testing": "./src/graphql.testing.ts" } }
```

```json
{ "name": "@acme/ui", "exports": { ".": "./src/index.ts" } }
```

```ts fragment
// apps/web/tactiql.config.ts (apps/site's adds serverComponents: true)
import { defineConfig } from '@tactiql/compiler';

export default defineConfig({
  schema: '../../libs/graphql/schema.graphql',
  output: '../../libs/graphql/src/graphql.ts',
});
```

The app depends on both packages (`"@acme/graphql": "workspace:*"`, `"@acme/ui": "workspace:*"`),
imports `startQuery` from `@acme/graphql`, and `libs/ui` imports its types from there too
(`import type { Todo } from '@acme/graphql'`). The Vite and Next.js configs are the ones above,
with nothing added: Vite serves the libraries because the workspace root is above them, and
Next.js compiles a linked package's source as it compiles the app's, with no
`transpilePackages`. In Vite's dev server, a change to a file of `libs/ui` changes the
app's query. `tactiql check` and `tactiql print`, run in the app's directory, include the libraries'
modules, and so does `tactiql transform`, which writes them by their path from the directory
above the app and the libraries (`build/apps/web/src/App.tsx`, `build/libs/ui/src/TodoCard.tsx`).

The generated module imports its types from `@tactiql/runtime`, and they resolve from the
package the module is in, not from the app. With pnpm's strict layout a package sees only its
own dependencies, so `libs/graphql` lists `@tactiql/runtime` too, at the version of tactiql
(`pnpm --filter @acme/graphql add @tactiql/runtime`). Without it the compiler cannot type what
`startQuery()` returns and says TACTIQL1353 at each import of an entry, and `tactiql check` prints
the command to run in that package.

Every app's config writes the same module: keep `schema`, `scalars`, `runtime` and `signals`
the same in each, or give each app a generated module of its own.

One config at the root for several apps works when the apps are of one kind: several Vite
apps, each with `tactiql({ config: '../../tactiql.config.ts' })`, and a root tsconfig that
includes every app. A Next.js app with `serverComponents: true` cannot share a config with a
Vite app: the Vite app's entry would count as a server route.

A package built to `dist/` with `.d.ts` files gives the compiler its types, not its code, so
schema data passed to one of its components is TACTIQL1007: the compiler cannot see what the
component reads. Either consume the package as source, as above, or have its props list what
they read, `todo: Pick<Todo, 'id' | 'text'> & { author: Pick<User, 'name'> }`: the fields
named there are the ones selected where the data is passed.

TactiQL's own packages (`@tactiql/runtime`, `@tactiql/compiler`, `@tactiql/cli`, `@tactiql/next`,
`@tactiql/unplugin`, `@tactiql/vite-plugin`) are never modules of the app, however the app reaches
them: a monorepo that compiles `@tactiql/runtime` from its `src` (tsconfig `paths`, or a workspace
link) gets the same queries and diagnostics as an app that installs it, and a check costs no more.
Which files are theirs is said by their `package.json`: its `name`, and the files it publishes
(`files`). A change of one of those `package.json` files is taken as a change of the tsconfig. A
tsconfig that includes such a file (a config run from inside the runtime's `src`, or an app whose
`package.json` is named `@tactiql/runtime`) is an error when the compiler starts, which names the
`package.json`. Only those six names count: an app of any other name, in the `@tactiql` scope or
not, is an app.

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
compiler emits that form (`tactiql print` shows the readable one). A server that checks that a
text hashes to its id (automatic persisted queries) accepts it, by GET or POST, with the
document cache or Graphcache. (This changed every id once.)

With `optimizeQueries: true`, the compiler can put a fragment used once on its
own type directly at the spread and combine matching fields. It can leave out a
guarded scalar already selected unconditionally. It keeps the original when the
new document is no shorter, the printers disagree, or validation fails. Native
fragment arguments, deferred queries, custom directives, mutations and subscriptions
keep their original documents. Independent requests stay separate.

`tactiql print` shows the named fragments for tracing reads and, when shorter,
the exact text sent (`sentDocument` in JSON). The shorter text changes the persisted
id. Deploy the new manifest and keep the old ids available for existing clients.
Clients sending only ids already send no query text.

While the documents are kept, urql sends the text and no id: its fetch body carries
`documentId` only when the document has no text, and its development build rejects such a
document. To send ids in development, use `@urql/exchange-persisted` with
`generateHash: persistedHash` (below), which sends the id and, when the server does not
know it, the text. With
`persisted` set, builds and `tactiql persist` write the `{ id: document }` manifest for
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
with `@tactiql/unplugin` when the `production` option, webpack's or Rspack's `mode`,
esbuild's `define` of `process.env.NODE_ENV` or else `NODE_ENV` says so; for
`tactiql transform` when `NODE_ENV` is `production`. A stripped operation only runs where
`NODE_ENV` is `production`: urql's development build checks each operation against its
document, so the runtime throws there, naming `NODE_ENV` and the fix. Prefer
`'production'`.

The manifest is every operation of the project, `{ id: document }` ordered by operation
name, the same file byte for byte whichever tool writes it: `tactiql persist`, and each
build (Vite, Rollup, Rolldown, esbuild, webpack, Rspack, both `next build` bundlers) when
it ends without errors, operations of modules it does not bundle included (but for a
module with an error, which `tactiql persist` refuses). It goes to
`persisted.manifest`. When that path is inside the build's output
directory or inside Vite's `public/`, Vite, Rollup and Rolldown emit it into the output as
an asset instead (at the same path relative to it, in SSR builds too); esbuild and webpack
write it to the path. A dev server never writes it: Vite's writes no manifest (it keeps
the documents), and `next dev` writes its own, which follows the code as you edit it, to
`<distDir>/tactiql/persisted-operations.json`; `next build` writes that file too. So a
server reads the manifest of the build that is running from
`process.env.TACTIQL_MANIFEST`, which `withTactiql` sets to that path (relative to the
project directory, where `next dev` and `next start` run):

```ts fragment
// app/graphql/route.ts: answers operations sent by id from the build's own manifest
import { readFileSync } from 'node:fs';

export async function POST(request: Request) {
  const { documentId, query, variables } = await request.json();
  // Read per request: `next dev` rewrites it as you edit.
  const manifest: Record<string, string> = JSON.parse(readFileSync(process.env.TACTIQL_MANIFEST!, 'utf8'));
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

### A Grafast server

The manifest has the shape `@grafserv/persisted` takes as `persistedOperations`: an
object from id to document. With it, a Grafserv server knows every operation of the build
before the first request, answers ids, and can refuse any other document. Gra*fast* plans
an operation the first time it runs it and reuses that plan for later requests, so each
operation of the app is planned once per server process.

```ts fragment
// graphile.config.ts: answer the build's operations by id
import { readFileSync } from 'node:fs';
import { PersistedPlugin } from '@grafserv/persisted';

const preset: GraphileConfig.Preset = {
  plugins: [PersistedPlugin],
  grafserv: {
    // `persisted.manifest` of tactiql.config.ts, written by the client's build
    persistedOperations: JSON.parse(readFileSync('persisted-operations.json', 'utf8')),
    // Stripped documents send `documentId`; `@urql/exchange-persisted` sends the hash extension.
    hashFromPayload: (request) => request.documentId ?? request.extensions?.persistedQuery?.sha256Hash,
    // The dev server sends document text: refuse it in production only.
    allowUnpersistedOperation: process.env.NODE_ENV !== 'production',
  },
};

export default preset;
```

The client must send ids for this: set `stripDocuments: 'production'`, or keep the
documents and send ids with `@urql/exchange-persisted` (`generateHash: persistedHash`).
`persistedOperations` is read when the server starts: deploy the server with the manifest
of the client build it serves, and restart it when that manifest changes.

## A REST API without a GraphQL server

TactiQL needs a GraphQL schema, not a GraphQL server. For a REST API, write the schema your
components should read and a resolver for each field that needs a call. urql's
`@urql/exchange-execute` then runs every operation in the browser, in place of a request to
a server. [`examples/rest`](../../examples/rest/README.md) is an app built this way.

```sh
npm install @urql/exchange-execute graphql
```

Put `executeExchange` where `fetchExchange` was. It runs subscriptions too, so they need no
`subscriptionExchange`. The components, the mutations and the cache work as they do with a server.

```ts example rest
// src/client.ts
import { Client, cacheExchange } from '@urql/core';
import { executeExchange } from '@urql/exchange-execute';
import { buildSchema } from 'graphql';
import sdl from '../schema.graphql?raw';
import { Rest, rootValue } from './resolvers';

const schema = buildSchema(sdl);

/**
 * `executeExchange` in the place of `fetchExchange`: it runs each operation here, against the
 * resolvers, and they call the REST API. Nothing is sent to `url`. Tests pass a fetch of their own.
 */
export function createClient(fetch: typeof globalThis.fetch = globalThis.fetch.bind(globalThis)): Client {
  return new Client({
    url: '/graphql',
    exchanges: [cacheExchange, executeExchange({ schema, rootValue, context: () => new Rest(fetch) })],
  });
}
```

The resolvers are ordinary functions that call `fetch`. Make a relation a function, as `author`
and `comments` are in the example's
[`src/resolvers.ts`](../../examples/rest/src/resolvers.ts#L34-L39). It runs only when a query
selects the field, so a list that shows titles calls `/posts`, and the call to `/users/…`
starts once a component reads `post.author.name`.

Know these limits before you choose it:

- **The browser makes every call.** A list of 50 posts with their authors is one call for the
  posts and then one per author. The example's `Rest` class asks for each path once per
  operation. If your API has an endpoint that takes several ids, batch them there. A refetch
  after a mutation makes all the calls of its query again.
- **It saves calls, not bytes in a response.** The REST API still sends whole objects.
- **It adds to the bundle.** `graphql` and the exchange add about 44 kB gzipped to the example's
  production build.
- **The documents must ship.** Leave out [`stripDocuments`](#persisted-operations). Without the
  text there is nothing to run, and every query fails.
- **No [`<Later>`](later.md#a-slow-part-of-a-page).** The exchange does not run `@defer`, and it fails
  every query when the schema declares the directive. Give a slow part
  [a query of its own](later.md#a-part-that-may-come-later) instead.
- **Vitest needs one copy of `graphql`.** Add
  `server: { deps: { inline: ['@urql/exchange-execute'] } }` to `test`, as the example's
  [`vitest.config.ts`](../../examples/rest/vitest.config.ts) does. Otherwise `graphql` throws
  `Cannot use GraphQLSchema "…" from another module or realm`.

When the calls or the bundle become a problem, move the schema and the resolvers to a server
or a worker, and put `fetchExchange` back in the client. The components do not change.

---

Next: [Reading data](queries.md) · [All guides](README.md)
