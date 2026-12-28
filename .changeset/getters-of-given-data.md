---
'@tactiql/compiler': patch
---

A function that returns data its component or function was given (`<Show get={() => todos[0]} />` in a component with a `todos` prop) and is typed `() => unknown` where it is handed is now followed as one that returns data of a query started beside it. Reading its result through a cast is `TACTIQL1056`. Before, the field was missing at run time and nothing was said. Read the fields in the function and return those, or give it a type that names them (`() => { text: string }`).
