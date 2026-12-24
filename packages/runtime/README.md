# @tactiql/runtime

Runs the operations the TactiQL compiler writes, on [urql](https://github.com/urql-graphql/urql): `startQuery`, `startMutation`, `startPages`, `QueryBoundary` and the rest, re-exported by the schema module `tactiql init` generates. `@tactiql/runtime/react` for React, `@tactiql/runtime/preact` for Preact, `@tactiql/runtime` without hooks, `@tactiql/runtime/signals` for queries as signals, `@tactiql/runtime/testing` for tests.

From your npm app, use the [TactiQL checkout](https://github.com/JoviDeCroock/TactiQL) at `../TactiQL` to install the runtime with the matching compiler and CLI.

```sh
node ../TactiQL/scripts/install.mjs
```

Keep the runtime and its urql dependencies in the app's production dependencies.
Use `@urql/core` 6.0.3 or later in the 6.x series. The React binding needs React 18
or later and urql 5. The Preact binding needs Preact 10.7.2 or later and `@urql/preact` 5.

The documentation is the [TactiQL guide](https://github.com/JoviDeCroock/TactiQL/tree/main/docs/guide).
