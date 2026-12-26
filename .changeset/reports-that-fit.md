---
'@tactiql/compiler': patch
'@tactiql/cli': patch
---

- `tactiql print --fixture` writes a value for a custom scalar whose type has an optional function, escapes an apostrophe in a prop's text, and finds the client of `connect(client)` through an import that ends in `.js` or uses a path alias.
- `tactiql print` says what a query mounted later asks after `remove: { from: list }`, takes a path from the project root in a directory below it, and says when the project has no operations.
- `tactiql usage` no longer calls a field a key of a type the config gives none (`keys: { Money: null }`).
- `tactiql init` reads `include` as TypeScript does: `.`, `**/name.ts` and `packages/*/src`.
- `tactiql codegen` says to run it again only when a file is out of date. With `--json`, a module that does not parse is in `diagnostics` alone.
- `tactiql impact --json` names the project of each place in `notKnown` when it reads several.
- A schema or config with a space JSON does not take (a no-break space) is refused where that space is.
