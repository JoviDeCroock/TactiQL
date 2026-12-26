# Bundlers, Next.js and monorepos

Run the compiler in your build tool, share components between apps, and fix a dev server that shows
an old query. For React on Vite, [Setup](setup.md) is all you need.

- [Without Vite](#without-vite): esbuild, Rollup, Rolldown, webpack, Rspack, or no bundler plugin
- [Next.js](#nextjs)
- [Monorepos](#monorepos)
- [Build caches](#build-caches), and what to do when a change does not show
- [Manual installation](#manual-installation)

## Without Vite

Save your API's `schema.graphql` next to `package.json`, then install the plugin and set up the project:

```sh
npm install @tactiql/runtime @urql/core urql
npm install -D @tactiql/cli @tactiql/compiler @tactiql/unplugin
npx --no -- tactiql init
```

Add the plugin to your bundler. For webpack:

```ts fragment
// webpack.config.mjs
import tactiql from '@tactiql/unplugin/webpack';

export default {
  // Keep your entry, output and module rules.
  plugins: [tactiql()],
};
```

The plugin is an ES module. If your config uses `require`, write
`const { default: tactiql } = require('@tactiql/unplugin/webpack')`.

For esbuild:

```ts fragment
// build.mjs
import tactiql from '@tactiql/unplugin/esbuild';
import { build } from 'esbuild';

await build({ entryPoints: ['src/main.tsx'], bundle: true, outdir: 'dist', plugins: [tactiql()] });
```

`@tactiql/unplugin/rollup`, `@tactiql/unplugin/rolldown` and `@tactiql/unplugin/rspack` work the same
way.

For Rsbuild, add the Rspack plugin under `tools`:

```ts fragment
// rsbuild.config.mjs
import { defineConfig } from '@rsbuild/core';
import tactiql from '@tactiql/unplugin/rspack';

export default defineConfig({
  tools: { rspack: { plugins: [tactiql()] } },
});
```

Rsbuild 1.2 loads a `rsbuild.config.ts` as CommonJS, which cannot load the plugin ("Cannot use
'import.meta' outside a module"). Name the file `rsbuild.config.mjs`.

Then [render your first query](setup.md#render-your-first-query). Start the app with your own command,
such as `npx webpack serve`, where that page runs Vite.

The plugin generates the schema module when the build starts, compiles your modules, fails the build
on an error and writes the [persisted manifest](persisted.md). In watch mode, a change recompiles
each module whose output it affects.

| Option | Default | What it sets |
| --- | --- | --- |
| `config` | found from `root` | The config file |
| `root` | the bundler's working directory | Where to look for the config |
| `production` | from the bundler's mode, else `NODE_ENV` | Whether `stripDocuments: 'production'` applies |
| `verify` | off | `true` adds the development [check of arguments](data-flow.md#assumptions) to the output |

Each entry exports the types `TactiqlUnpluginOptions` and `BuildOptions`. Import them from there:
the package root refers to the types of every bundler.

### Without a plugin API

For `tsc` or a custom pipeline, compile the sources first:

```sh
npx --no -- tactiql transform --out-dir build/src           # every module of the project, with source maps
npx --no -- tactiql transform src/App.tsx --stdout          # one module
npx --no -- tsc -p tsconfig.json --noEmit && npx --no -- esbuild build/src/main.tsx --bundle --outdir dist
```

- Modules keep their paths relative to the root. Nothing is written when there is an error.
- Type-check the sources, not the output: compiled TypeScript starts with `// @ts-nocheck`.
- `tactiql persist` writes the manifest.
- `--json` lists each module's `dependencies` and `dependents`, for a pipeline that keeps outputs
  between runs.

## Next.js

1. Install the packages. Keep `@tactiql/next` in `dependencies`, because `next start` loads your
   config on the production server.

   ```sh
   npm install @tactiql/next @tactiql/runtime @urql/core urql
   npm install -D @tactiql/cli @tactiql/compiler
   ```

2. Save your API's `schema.graphql` next to `package.json` and run `npx --no -- tactiql init`. It writes
   `tactiql.config.ts`, `src/graphql.ts`, `src/graphql.testing.ts`, `src/QueryRoot.tsx`, a first component
   and a section in `AGENTS.md` for [coding agents](cli.md#working-with-coding-agents).

3. Add `serverComponents: true` to `tactiql.config.ts` if you use the app router.

4. Wrap your Next.js config:

   ```ts fragment
   // next.config.ts
   import { withTactiql } from '@tactiql/next';

   export default withTactiql({ /* your Next.js config */ });
   ```

5. Fetch in a page. This one uses the Todos schema. Put your API's address in `connect()`:

```tsx
// src/queries.ts
import { defineQuery } from './graphql';

export const openTodos = defineQuery((query) => query.todos({ status: 'OPEN', limit: 10 }));

// app/page.tsx
import { connection } from 'next/server';
import { cache, Suspense } from 'react';
import { connect } from '../src/graphql';
import { openTodos } from '../src/queries';

// One client per request, so visitors never share a cache.
const getApi = cache(() => connect({ url: 'https://example.com/graphql' }));

async function TodoList() {
  await connection(); // fetch per request, not at build time
  const todos = await getApi().fetch(openTodos);
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}

export default function Page() {
  return <Suspense fallback={<p>Loading…</p>}><TodoList /></Suspense>;
}
```

These are the paths of a new `create-next-app`: pages in `app/`, and TactiQL's files in `src/`. If your
pages are in `src/app/`, import from `../graphql` and `../queries`. Keep the `<Suspense>`: new apps turn
on [Cache Components](server.md#with-cache-components), and a fetch outside it is then an error. If your
API needs the visitor's token, see [Signed-in apps](signed-in.md#fetch-as-the-visitor).

Run `npx --no -- tactiql check` and `npm run dev`. For client components that load, refresh or change
data, read [Server rendering](server.md#server-components) next. In the pages router, use a urql
`Provider` and `QueryRoot` as in [Setup](setup.md#render-your-first-query).

It works with Turbopack and webpack:

| | Turbopack | webpack |
| --- | --- | --- |
| [Next.js 16](https://nextjs.org/docs/app/guides/upgrading/version-16#turbopack-by-default) | the default | `next dev --webpack`, `next build --webpack` |
| [Next.js 15](https://nextjs.org/docs/15/app/api-reference/cli/next) | `next dev --turbopack`, `next build --turbopack` | the default |

`withTactiql(nextConfig, options)` takes these options:

| Option | Default | What it sets |
| --- | --- | --- |
| `config` | found from `root` | The TactiQL config file |
| `root` | the directory `next` runs in | Where to look for the config |
| `verify` | on in `next dev` | The development [check of arguments](data-flow.md#assumptions) |
| `buildManifest` | `<distDir>/tactiql/persisted-operations.json` | Where the build's own [manifest](persisted.md#in-nextjs) goes |

### Memory in Turbopack builds

Turbopack runs a worker per core. On macOS and Linux they share one compiler process, which ends
with the build. If the build prints that the shared compiler did not start, each worker runs a type
checker of its own. The output is the same, and the build uses more memory.

The workers reach the shared process through a socket in the temporary directory. The message names
what is wrong with that directory. To fix it, set an environment variable:

| Variable | Effect |
| --- | --- |
| `TACTIQL_NEXT_COMPILER_DIR=<dir>` | Puts the socket in that directory. Its parent must exist, and it must be yours alone: not a link, and not open to the group or others |
| `TACTIQL_NEXT_SHARED_COMPILER=0` | Turns the shared process off, without a message |

On Windows there is no shared process: each worker compiles on its own, and the build says so once.
After a `next dev` that was killed with `SIGKILL`, the process can live on for a minute.

## Monorepos

Share packages as source, so that the compiler can follow a component of a shared package like one
of the app. Each app has its own `tactiql.config.ts`. The generated module lives in a shared
package.

```text
acme/
  pnpm-workspace.yaml     (or "workspaces" in package.json)
  libs/graphql/           schema.graphql, src/graphql.ts (generated)
  libs/ui/                src/index.ts, src/TodoCard.tsx
  apps/web/               tactiql.config.ts, vite.config.ts, src/
  apps/site/              tactiql.config.ts, next.config.ts, src/
```

1. Point each shared package's `exports` at its source (or use tsconfig `paths`):

   ```json
   { "name": "@acme/graphql", "exports": { ".": "./src/graphql.ts", "./testing": "./src/graphql.testing.ts" } }
   ```

   ```json
   { "name": "@acme/ui", "exports": { ".": "./src/index.ts" } }
   ```

2. Point each app's config at the shared schema and module:

   ```ts fragment
   // apps/web/tactiql.config.ts (apps/site's adds serverComponents: true)
   import { defineConfig } from '@tactiql/compiler';

   export default defineConfig({
     schema: '../../libs/graphql/schema.graphql',
     output: '../../libs/graphql/src/graphql.ts',
   });
   ```

3. Let the app depend on both packages (`"@acme/graphql": "workspace:*"`,
   `"@acme/ui": "workspace:*"`). Import `startQuery` from `@acme/graphql`, also in `libs/ui`.
4. Add `@tactiql/runtime` to `libs/graphql` too, at the same version as the CLI:
   `pnpm --filter @acme/graphql add @tactiql/runtime`. The generated module imports its types from
   there. If it is missing, `tactiql check` reports TACTIQL1353 and prints the command to run.

The Vite and Next.js configs need nothing extra, not even `transpilePackages`. Run `tactiql check`
in the app's directory: it includes the shared packages' modules. In Vite's dev server, a change in
`libs/ui` updates the app's query.

### One module, several configs

Every app's config writes the same generated module. Keep `schema`, `scalars`, `runtime` and
`signals` the same in each, or give each app a generated module of its own.

Several Vite apps can also share one config at the root, with
`tactiql({ config: '../../tactiql.config.ts' })` in each and a root tsconfig that includes them all.
A Next.js app with `serverComponents: true` can't share a config with a Vite app, whose entry would
count as a server route.

### A package built to `dist`

A built package gives the compiler types and no code, so it can't see what a component there reads.
Passing schema data to one is an error (TACTIQL1007). Consume the package as source, or let its
props name the fields: `todo: Pick<Todo, 'id' | 'text'> & { author: Pick<User, 'name'> }`. Those
fields are then selected where the data is passed.

### TactiQL's own packages

The compiler recognizes TactiQL's six packages by the `name` in their `package.json` and never
treats them as modules of your app, also when a monorepo compiles `@tactiql/runtime` from source. A
tsconfig that includes their files is an error at startup.

## Build caches

There is nothing to configure. A module's compiled query depends on the components it renders, on
the modules that read its data, and on the types they use. The plugins track this and recompile what
a change affects. They also take part in the caches of Vite, Vitest, Rollup, Rolldown, esbuild,
webpack, Rspack and Turbopack, on disk and in memory.

A cache **outside** these does not know about it. A task runner that caches a build, or a transform
cache of your own, must use every source file of the TypeScript project and the schema as its key. A
key made from one module's text serves an old query.

### When a change does not show

| Symptom | Cause | What to do |
| --- | --- | --- |
| Next.js: even a change to the page's text does not reach the browser | The dev server missed the file event | Restart it. If your file system drops events, use webpack with polling: `WATCHPACK_POLLING=500 next dev --webpack` (Next.js 15: without `--webpack`) |
| Next.js with webpack: a new route answers 404 | A route directory made in the first seconds after `next dev` starts. It happens without TactiQL too | Restart `next dev` |
| Vite: the second of two quick saves is missing | Vite's file watcher misses a save within 50 ms of the first, such as a formatter's | Save the file again |
| Vite: no change ever shows | The file system sends no events, such as a network share | Set `server.watch` to `{ usePolling: true, interval: 100 }` |
| Rollup watch: a file created as a build ended is missing | Rollup's watcher takes it as already there | Save it, or any other file |
| `tactiql check --watch` misses changes | The file system sends no events | Add `--poll` |

Polling reads file times all the time, which costs CPU on a large project.

### Changes to the config

Dev servers, watch builds and `tactiql check --watch` load a changed `tactiql.config.*` again and
recompile every module. If the new config fails, they report it and keep using the last one that
loaded. Creating a schema file that the config names retries it. Only a different `backend` needs a
restart.

### File names in another case

An import whose case differs from the file's name (`./todorow` for `TodoRow.tsx`) is an error
(TACTIQL1260). It works on some file systems and fails on others.

## Manual installation

### A commit that is not on npm

This installs TactiQL from a checkout into an npm app. Run it from your app's directory, in place of
the two `npm install` commands of [Setup](setup.md#setup):

```sh
git clone https://github.com/JoviDeCroock/TactiQL.git ../TactiQL   # or use an existing checkout
node ../TactiQL/scripts/install.mjs
npx --no -- tactiql init
```

The installer builds the packages, picks the ones your app needs and installs them as tarballs. It
adds missing urql dependencies and leaves your existing versions and TypeScript alone.

- `--dry-run` shows the package list and writes nothing.
- `--built` uses a build you already made in the checkout with `pnpm install --frozen-lockfile` and
  `pnpm build`.
- Commit `vendor/tactiql/` with your `package.json` and lockfile. `npm ci` then works without the
  checkout.
- If npm fails, the installer restores the manifest and lockfile, unless something else edited the
  manifest. Run `npm ci` to restore the previous dependencies.
- If it reports unexpected build output, move the files it names out of that package's `dist`
  directory, or use a fresh checkout.

To upgrade, pick a commit in the checkout and run the installer again. Record the commit with your
change.

### With pnpm, Yarn or Bun

The installer is for npm. For another package manager, pack the packages yourself. You need the
checkout at `../TactiQL` and pnpm 12.21.0:

```sh
pnpm --dir ../TactiQL install --frozen-lockfile
pnpm --dir ../TactiQL build
mkdir -p vendor/tactiql
pnpm --dir ../TactiQL --filter '@tactiql/*' pack --out "$PWD/vendor/tactiql/%s.tgz"
```

The CLI and the plugins depend on `@tactiql/compiler` by version. **Before** you add the packages,
point that dependency at the local archive:

| Package manager | Where | Entry |
| --- | --- | --- |
| pnpm | `pnpm-workspace.yaml`, at the workspace root | `overrides:` as below |
| Yarn Classic | `package.json` | `"resolutions": { "@tactiql/compiler": "file:vendor/tactiql/tactiql-compiler.tgz" }` |
| Bun | `package.json` | the same entry under `overrides` |

```yaml
overrides:
  '@tactiql/compiler': file:./vendor/tactiql/tactiql-compiler.tgz
```

In a workspace the path starts at the root: `file:./apps/shop/vendor/tactiql/tactiql-compiler.tgz`
for an app in `apps/shop`. For Next.js, override `@tactiql/unplugin` with `tactiql-unplugin.tgz` as
well.

Then add the packages. For React and Vite with pnpm:

```sh
pnpm add ./vendor/tactiql/tactiql-runtime.tgz urql@5 @urql/core@6
pnpm add -D ./vendor/tactiql/tactiql-cli.tgz ./vendor/tactiql/tactiql-compiler.tgz ./vendor/tactiql/tactiql-vite-plugin.tgz
pnpm exec tactiql init
```

With npm, use `npm install` and `npm install -D` on the same files. Commit the overrides, the
archives and the lockfile together. For an upgrade, pack into a new directory and update every path,
so that two builds of one version never share a path.

---

Next: [A REST API without a GraphQL server](rest-api.md) · [All guides](README.md)
