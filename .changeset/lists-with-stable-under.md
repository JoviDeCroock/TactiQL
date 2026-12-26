---
'@tactiql/compiler': patch
'@tactiql/runtime': patch
---

A list with `stableUnder` is no longer left with old values, or asked again for nothing, after a mutation. When your code reads one list with two sets of arguments, the mutation's result carries the fields of both reads. When a row links to a union whose types all have key fields, the result carries that link, as it does a link to an object type.
