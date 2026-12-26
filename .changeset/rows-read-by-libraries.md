---
'@tactiql/compiler': patch
---

A function or component you give to a library's chart or table (`<Tooltip formatter={(value, name, item) => ...} />`) and
that reads fields of the row it is called with is reported as TACTIQL1352 in more shapes: `(item ?? {}).done`,
`(item || {}).done`, `'done' in item`, a row assigned to a variable or put in an object first, a function of your own that
is called `Number` or `String`, and a row in a type with more than forty members. These fields were missing at run time
and nothing said so.
