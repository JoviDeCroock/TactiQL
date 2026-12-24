# @tactiql/vite-plugin

The compiler in Vite: compiles modules in dev (with HMR across fragments) and in builds, and in Vitest.

In a React and Vite app, with Node.js 22.18 or later:

```sh
npm install @tactiql/runtime @urql/core urql
npm install -D @tactiql/cli @tactiql/compiler @tactiql/vite-plugin
npx --no -- tactiql init
```

`tactiql init` adds it to `vite.config.ts`: `plugins: [tactiql(), react()]`.

The documentation is the [TactiQL guide](https://github.com/JoviDeCroock/TactiQL/tree/main/docs/guide).
