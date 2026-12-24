# @tactiql/compiler

The compiler: reads what components and functions read of the generated schema types, with the TypeScript 7 type checker, and writes the GraphQL documents. It runs on the project's `typescript` when that is 7.1 or newer, otherwise on `tsrs`, which it depends on: an app on TypeScript 5 keeps its TypeScript.

From your npm app, use the [TactiQL checkout](https://github.com/JoviDeCroock/TactiQL) at `../TactiQL` to install the compiler with the matching runtime and CLI.

```sh
node ../TactiQL/scripts/install.mjs
```

Used through `@tactiql/cli`, `@tactiql/vite-plugin`, `@tactiql/unplugin` or `@tactiql/next`; `defineConfig` types `tactiql.config.ts`.

The documentation is the [TactiQL guide](https://github.com/JoviDeCroock/TactiQL/tree/main/docs/guide).
