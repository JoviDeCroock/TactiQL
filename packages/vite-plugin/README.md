# @tactiql/vite-plugin

The compiler in Vite: compiles modules in dev (with HMR across fragments) and in builds, and in Vitest.

From your npm app with Vite installed, use the [TactiQL checkout](https://github.com/JoviDeCroock/TactiQL) at `../TactiQL` to install the plugin and its matching compiler, runtime and CLI.

```sh
node ../TactiQL/scripts/install.mjs
```

`tactiql init` adds it to `vite.config.ts`: `plugins: [tactiql(), react()]`.

The documentation is the [TactiQL guide](https://github.com/JoviDeCroock/TactiQL/tree/main/docs/guide).
