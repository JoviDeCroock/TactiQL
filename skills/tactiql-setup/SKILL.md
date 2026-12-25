---
name: tactiql-setup
description: Install TactiQL with npm in an application, connect its GraphQL schema and endpoint, or fix a first query that fails during setup.
---

# Connect an app to TactiQL

Work in the package that renders the screen. Check its framework, bundler, schema SDL, client setup and the tsconfig that includes the app source. A root tsconfig that only contains project references may point to a separate `tsconfig.app.json`.

When introducing TactiQL to an existing urql app, start with one screen that shares a typed child with another screen. Its field reads determine the fragment both parents fetch. Keep the existing client and exchanges. If the task calls for a fixed document shared with non-TypeScript clients, the app can keep using its existing urql operation.

Follow the [setup guide](https://github.com/JoviDeCroock/TactiQL/blob/main/docs/guide/setup.md#setup). In a React app on Vite with npm, run this in the app directory:

```sh
npm install @tactiql/runtime @urql/core urql
npm install -D @tactiql/cli @tactiql/compiler @tactiql/vite-plugin
```

Preserve the app’s TypeScript and package manager. For Preact, install `@urql/preact` in place of `urql`. For Next.js, install `@tactiql/next` in `dependencies` in place of the Vite plugin. To run a commit that is not on npm, use [manual installation](https://github.com/JoviDeCroock/TactiQL/blob/main/docs/guide/bundlers.md#manual-installation) and commit `vendor/tactiql` with the lockfile. In Preact, check that the runtime is `@tactiql/runtime/preact`. With Next.js App Router, wrap the existing Next config in `withTactiql()` and enable `serverComponents` in the TactiQL config. For App Router, continue with `npx --no -- tactiql agents server-components`: fetch in a server component and hydrate interactive children that call hooks.

For a Vite app using React or Preact:

1. Put the schema SDL in `schema.graphql` next to the app's package.json, or point an existing TactiQL config at its actual SDL file(s). Run `npx --no -- tactiql init`. The generated module (default `src/graphql.ts`) supplies typed fields and helpers. Run `npx --no -- tactiql codegen` after schema or scalar mapping changes.
2. With Vite, add `tactiql()` from `@tactiql/vite-plugin` before the existing React or Preact plugin. Set the config's `tsconfig` to the project that includes both the generated module and the component. Other supported bundlers use the matching `@tactiql/unplugin` entry.
3. Reuse the app's urql Provider and client. For a new client, use `new Client({ url, exchanges: [cacheExchange, fetchExchange] })` from `@urql/core` with the app's GraphQL URL. Mount the generated `QueryRoot` inside the Provider. The endpoint belongs to the client; the SDL path belongs to the build.
4. Render the first component `init` wrote, or choose another real root field from the user's schema and render a scalar read from `startQuery()`; handle nullable fields. Run `npx --no -- tactiql check`, print the operation it names, and open the screen. Confirm the value came from the intended endpoint. A valid document with a failed HTTP request calls for checking the URL, credentials or response in the app.
