---
'@tactiql/compiler': patch
---

A function called through a type written apart from it no longer loses a field it reads past that type. In `const table: { run: (what: { id: string }) => string } = { run: credit }`, where `credit` reads `(what as any).done`, `table.run(todo)` now asks for `done`. The same goes for a function kept in a list, a class's field, a context, a store (`useStore((state) => state.act)`) or a `let`, one put in a table, list or Map later, one returned by a function with a written return type, one of several chosen, and an implementation of an interface. It also holds for components (`const Show: React.FC<{ row: { id: string } }> = Row`), for a named function handed to a library (`todos.map(credit)`), and for a copy handed over (`credit({ ...todo })`).

A function that takes such data as `any` is followed by the names it reads. Where it hands the data on whole, the check reports an error that names the function.

A generic table whose columns have a member named `sort`, `fill` or `reverse` (`column.sort ? [...rows].sort(column.sort) : rows`) is no longer refused with TACTIQL1055 as changing its columns.
