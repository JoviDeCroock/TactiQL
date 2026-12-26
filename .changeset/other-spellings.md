---
'@tactiql/compiler': patch
---

- A function wrapped in `!` (`const load = (() => ...)!`) is followed as the function it is, a page function included.
- `- -size.value` in an argument is no longer compiled to `--size.value`.
- `if (!open) { log(); return null; }` holds the reads after it behind `open`, as a lone `return` does.
- A `flatMap()` in an optimistic value whose function may return null is an error, as with `map()`.
- A loader with a getter in it is read, development builds check the props of a client component exported with `export default Name`, and a watcher selects a mutation's fields again after an edit removes an `import()` of a module that exports a `Map` of functions.
