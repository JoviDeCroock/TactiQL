---
'@tactiql/compiler': patch
---

A function that a generic helper makes of query data (`hold(make(todo))` with `const make = <T,>(value: T) => () => value`, a `useLatest(todo)` hook, `new Box(todo).get`) and a generator that yields it are now followed when another module keeps them. Reading the result there through a cast is `TACTIQL1056`. Before, the field was missing at run time and nothing was said. Read the fields first and hand over those, or keep the function under a type that names them (`() => { text: string }`).
