# @tactiql/next

`withTactiql()`: the compiler in Next.js, with Turbopack and webpack, for server and client components.

In a Next.js app, with Node.js 22.18 or later:

```sh
npm install @tactiql/next @tactiql/runtime @urql/core urql
npm install -D @tactiql/cli @tactiql/compiler
```

With `schema.graphql` next to `package.json`, run `npx --no -- tactiql init`, wrap your config in `withTactiql()`, and for the App Router set `serverComponents: true` in `tactiql.config.ts`. [Next.js](https://github.com/JoviDeCroock/TactiQL/blob/main/docs/guide/bundlers.md#nextjs) in the guide has the details.

Keep the adapter in `dependencies` so `next start` can load your Next.js config
after `npm ci --omit=dev`.

The documentation is the [TactiQL guide](https://github.com/JoviDeCroock/TactiQL/tree/main/docs/guide).
