# @tactiql/runtime

Runs the operations the TactiQL compiler writes, on [urql](https://github.com/urql-graphql/urql): `startQuery`, `startMutation`, `startPages`, `QueryBoundary` and the rest, re-exported by the schema module `tactiql init` generates. `@tactiql/runtime/react` for React, `@tactiql/runtime/preact` for Preact, `@tactiql/runtime` without hooks, `@tactiql/runtime/signals` for queries as signals, `@tactiql/runtime/testing` for tests.

```sh
npm install @tactiql/runtime urql @urql/core
```

A dependency of the app; the other packages are dev dependencies.

The documentation is the [TactiQL guide](https://github.com/JoviDeCroock/NoGQL/tree/main/docs/guide).
