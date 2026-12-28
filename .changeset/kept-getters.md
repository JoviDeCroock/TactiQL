---
'@tactiql/compiler': patch
---

A function that returns query data and is typed `() => unknown` is now followed out of the list, `Map`, `Set` or record it is kept in, and into `useMemo`, `useState`, `useReducer` and `useSyncExternalStore`. The same holds for a function that is a member of what is kept (`registry.get(id)!.load()`), taken from it by a pattern, run by a helper that is given it, or handed over in a context. Reading its result through a cast is `TACTIQL1056`. Before, the field was missing at run time and nothing was said. Read the fields in the function and return those, or, for a function kept in a list, `Map` or `Set`, give it a return type that names them (`() => { text: string }`).
