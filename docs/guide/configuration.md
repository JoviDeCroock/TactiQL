# Configuration

Every option of `tactiql.config.ts`, and how to set up the client it works with.

## The config file

`tactiql init` writes this file. Check that `schema` points to your schema and that your TypeScript
project includes the generated file.

```ts
// tactiql.config.ts
import { defineConfig } from '@tactiql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts', // generated; must be included by your tsconfig
});
```

Paths resolve against the config file's directory, also with `--config path/to/tactiql.config.ts`. A
Vite project with separate app and tooling configs needs `tsconfig: 'tsconfig.app.json'`.

In Vite, put the plugin before React's:

```ts
// vite.config.ts
import tactiql from '@tactiql/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [tactiql(), react()] });
```

## Options of `connect()`

`connect(options)` makes the client your app sends its requests with. Pass `connect(options).client` to
the `Provider`. It also takes a urql `Client` you made yourself.

| Option | What it sets |
| --- | --- |
| `url` | Your GraphQL endpoint. Required |
| `fetchOptions` | Headers and other options of `fetch`, or a function that returns them for each request |
| `fetch` | A function to use in place of the global `fetch` |
| `exchanges` | urql exchanges, such as one for [subscriptions](subscriptions.md#connect-to-your-server) or auth. By default urql's `cacheExchange` and `fetchExchange` |
| `requestPolicy` | The [request policy](loading.md#request-policies) of queries that don't set one |
| `preferGetMethod` | `false` sends every query as POST. urql otherwise uses GET for short ones |
| `directives` | Values for [operation directives](definitions.md#operation-directives) |

On a server there are five more:

| Option | What it sets |
| --- | --- |
| `clientComponentsAsVisitor`, `session` | For pages of [signed-in visitors](signed-in.md#what-each-option-does) |
| `shared` | `true` allows [one api for every visitor](signed-in.md#one-api-for-public-data) |
| `stream` | `true` streams a [`<Later>`](later.md#a-slow-part-of-a-page) part after the rest of the page. On by default in Next.js |
| `signal` | An `AbortSignal`, or a function that returns one. Aborting it stops the visitor's queries. Next.js sets it for you |

## The client and its boundaries

- **Provider.** Wrap the app in urql's `Provider`, exported by `@tactiql/runtime/react` and
  `@tactiql/runtime/preact`.
- **Loading and errors.** Render components that call `startQuery()` under a `QueryBoundary` from
  the generated module. It shows a first load, and a failed one with a retry
  ([Errors](loading.md#loading-and-errors)). `src/QueryRoot.tsx` has one.
- **Subscriptions** need urql's `subscriptionExchange`. See
  [Connect to your server](subscriptions.md#connect-to-your-server).
- **A new client.** When the `Provider` gets another client, queries start over and polling on the
  old client stops. The first load suspends, even with `keepPrevious`. Component state such as an
  unsaved draft stays: to clear it when accounts change,
  [key the Provider by session](signals.md#sign-in-and-sign-out-connectsignal).

## Every option

### Project

| Option | Default | What it sets |
| --- | --- | --- |
| `schema` | required | SDL file or files, or an introspection result (`.json`), alone or with SDL files that `extend` it |
| `output` | `src/graphql.ts` | The generated module that you import `startQuery` and the types from |
| `tsconfig` | `tsconfig.json` | The TypeScript project to compile |
| `runtime` | `@tactiql/runtime/react` | `@tactiql/runtime/preact`, or a module of your own with the same exports |
| `backend` | the project's `typescript` when it is 7.1 or newer, else `tsrs` | The type checker the compiler runs on. An app on TypeScript 5 keeps its own `tsc` and lint |
| `scalars` | `{}` | TypeScript types for custom scalars: `{ DateTime: 'string' }`. Each is exported under its name. Name the JSON type the server sends: nothing converts it, and a value typed `Date` is still a string at run time |
| `tests` | [see below](#test-files) | Which files are tests |
| `diagnostics` | `{}` | Change notes and warnings by code: `'off'` hides one, `'error'` makes it fail. `{ TACTIQL1372: 'error' }` fails CI on a read of a deprecated field |

Save an introspection result with `inputValueDeprecation: true`, or its deprecated arguments are
missing. An error stays an error whatever `diagnostics` says. To silence a note or warning in one
place, write `// tactiql-ignore <code>` on the line before.

### Queries

| Option | Default | What it sets |
| --- | --- | --- |
| `keyFields` | `['id']` | Fields selected on every object that has them. `false` selects only what you read |
| `keys` | `{}` | Key fields of one type: `{ Repository: ['nameWithOwner'] }`, or `null` for a type without a key: `{ ReactionGroup: null }`. See [Keys](cache.md#keys) |
| `refetch` | `{}` | The Query field that loads an object of a type by its key: `{ Board: 'board' }`. Types that implement `Node` use `node(id:)`. See [Lists inside an object](nested-lists.md) |
| `later` | from the schema | `'defer'` when your server answers `@defer` but its SDL does not declare it. See [`<Later>`](later.md#a-slow-part-of-a-page) |
| `operationDirectives` | `{}` | Directives sent on every operation, with their arguments: `{ inContext: ['country', 'language'] }`. See [Operation directives](definitions.md#operation-directives) |
| `optimizeQueries` | `false` | [Shorter documents](persisted.md#shorter-documents) |
| `fragmentArguments` | `'inline'` | `'native'` also prints the [fragment arguments](components.md#fragment-arguments) syntax for servers that support it |
| `persisted` | off | `true`, or `{ manifest, stripDocuments }`. See [Persisted operations](persisted.md) |
| `snapshot` | on when `tactiql.operations.graphql` exists | The [operations snapshot](costs.md#what-a-change-costs). `true` or a path requires it, `false` turns it off |

### Cache and results

| Option | Default | What it sets |
| --- | --- | --- |
| `graphcache` | not set | `true` when the client uses the [normalized cache](cache.md#opting-in-to-the-normalized-cache): writes `graphql.cache.ts`. `'schema'` puts the whole schema in that file |
| `embedKeyless` | `false` | With Graphcache, `true` says that object types without key fields are kept inside their parent on purpose, so `tactiql check` stops noting them. A type with an `ID` field is still noted |
| `mutationResults` | `'own'` | `'own'`: a mutation selects what its call reads, and what a list with `stableUnder` shows. `'shared'`: also what other queries read of the objects it returns. See [the cache](cache.md) |
| `subscriptionResults` | `'shared'` | `'own'`: an event selects only what its caller reads. Other screens then keep their old values, because no query is asked again after an event |

Installing Graphcache changes nothing by itself. A module that imports it without `graphcache` in
the config gives a warning (TACTIQL1251), which `graphcache: false` turns off.

### Frameworks

| Option | Default | What it sets |
| --- | --- | --- |
| `signals` | `false` | `true` adds `live()` to `connect()`. See [Queries as signals](signals.md) |
| `serverComponents` | `false` | `true` for React server components: a hook in a function the server runs is then an error. `{ entries: ['src/routes/*.tsx'] }` names more files that the framework runs. See [Server components](server.md#server-components) |

### Test files

By default, these are tests:

- `**/*.{test,spec}.*` and `**/*.stories.*`
- `**/__tests__/**` and `**/__mocks__/**`
- `test/**`, `tests/**` and `e2e/**` at the project's root

A test's reads are checked but never add fields to the app's queries
([What a test reads](testing.md#what-a-test-reads)). Set `tests` to your own globs, or to `[]` to
turn this off.

---

Next: [The CLI and coding agents](cli.md) · [All guides](README.md)
