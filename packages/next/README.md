# @tactiql/next

`withTactiql()`: the compiler in Next.js, with Turbopack and webpack, for server and client components.

From your npm app with Next.js installed, use the [TactiQL checkout](https://github.com/JoviDeCroock/TactiQL) at `../TactiQL` to install the adapter and its matching plugins, compiler, runtime and CLI.

```sh
node ../TactiQL/scripts/install.mjs
```

Keep the adapter in `dependencies` so `next start` can load your Next.js config
after `npm ci --omit=dev`.

The documentation is the [TactiQL guide](https://github.com/JoviDeCroock/TactiQL/tree/main/docs/guide).
