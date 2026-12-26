---
'@tactiql/compiler': patch
---

The keys in a grid's columns and a form's paths are found in more shapes: a getter (`get accessorKey() { ... }`), a key
under a computed name, groups of groups of columns, and a path passed through several consts. Each selects its field, or is
reported where only the running program knows it.

Reading data back out of an element's props is reported as TACTIQL1001 also with a pattern in a parameter
(`tabs.map(({ props }) => props.todo.text)`), in a `for...of` loop or an assignment, and with `tab['props']`.
