# @tactiql/cli

The `tactiql` command: `init` (sets TactiQL up, in an existing urql app too), `codegen`, `check`, `print`, `why`, `persist`, `transform`, `explain`, `agents`. `tactiql <command> --help` says what each does.

From your npm app with `schema.graphql` in place, use the [TactiQL checkout](https://github.com/JoviDeCroock/TactiQL) at `../TactiQL` to install the CLI, runtime and compiler together.

```sh
node ../TactiQL/scripts/install.mjs
npx --no -- tactiql init
```

The documentation is the [TactiQL guide](https://github.com/JoviDeCroock/TactiQL/tree/main/docs/guide).
