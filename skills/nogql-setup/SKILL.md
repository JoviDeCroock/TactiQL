---
name: nogql-setup
description: Install NoGQL with npm in an application, connect its GraphQL schema and endpoint, or fix a first query that fails during setup.
---

# Connect an app to NoGQL

Work in the package that renders the screen. Check its framework, bundler, schema SDL, client setup and the tsconfig that includes the app source. A root tsconfig that only contains project references may point to a separate `tsconfig.app.json`.

When introducing NoGQL to an existing urql app, start with one screen that shares a typed child with another screen. Its field reads determine the fragment both parents fetch. Keep the existing client and exchanges. If the task calls for a fixed document shared with non-TypeScript clients, the app can keep using its existing urql operation.

Build the packages into the app’s `vendor/nogql` directory using the [source installation instructions](https://github.com/JoviDeCroock/NoGQL/blob/main/docs/guide/setup.md#setup). For React with Vite, install the resulting tarballs:

```sh
npm install ./vendor/nogql/nogql-runtime.tgz urql@5 @urql/core@6 graphql@17
npm install -D ./vendor/nogql/nogql-cli.tgz ./vendor/nogql/nogql-compiler.tgz ./vendor/nogql/nogql-vite-plugin.tgz typescript@7.1.1-rc
```

Preserve an existing compatible checker (TypeScript 7.1 or tsrs) and the project's package manager. In Preact, use `@urql/preact` in place of `urql` and set `runtime: '@nogql/runtime/preact'`. With Next.js App Router, install the `nogql-next.tgz` and `nogql-unplugin.tgz` tarballs alongside the compiler and CLI, wrap the existing Next config in `withNogql()`, and enable `serverComponents` in the NoGQL config. For App Router, continue with `npx nogql agents server-components`: fetch in a server component and hydrate interactive children that call hooks.

For a Vite app using React or Preact:

1. Put the schema SDL in `schema.graphql` next to the app's package.json, or point an existing NoGQL config at its actual SDL file(s). Run `npx nogql init`. The generated module (default `src/graphql.ts`) supplies typed fields and helpers. Run `npx nogql codegen` after schema or scalar mapping changes.
2. With Vite, add `nogql()` from `@nogql/vite-plugin` before the existing React or Preact plugin. Set the config's `tsconfig` to the project that includes both the generated module and the component. Other supported bundlers use the matching `@nogql/unplugin` entry.
3. Reuse the app's urql Provider and client. For a new client, use `new Client({ url, exchanges: [cacheExchange, fetchExchange] })` from `@urql/core` with the app's GraphQL URL. Mount the generated `QueryRoot` inside the Provider. The endpoint belongs to the client; the SDL path belongs to the build.
4. Choose one real root field from the user's schema. Render a scalar read from `startQuery()`; handle nullable fields. Run `npx nogql check`, print the operation it names, and open the screen. Confirm the value came from the intended endpoint. A valid document with a failed HTTP request calls for checking the URL, credentials or response in the app.
