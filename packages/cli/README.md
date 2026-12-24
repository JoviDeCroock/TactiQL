# @tactiql/cli

The `tactiql` command: `init` (sets TactiQL up, in an existing urql app too), `codegen`, `check`, `print`, `why`, `persist`, `transform`, `explain`, `agents`. `tactiql <command> --help` says what each does.

In a React and Vite app with `schema.graphql` next to its `package.json`, and Node.js 22.18 or later:

```sh
npm install @tactiql/runtime @urql/core urql
npm install -D @tactiql/cli @tactiql/compiler @tactiql/vite-plugin
npx --no -- tactiql init
```

Keep the `--no --`: the unscoped npm package `tactiql` is an unrelated project.

The documentation is the [TactiQL guide](https://github.com/JoviDeCroock/TactiQL/tree/main/docs/guide).
