---
'@tactiql/compiler': patch
---

A dev server does not write the operations snapshot after an edit that leaves a function's reads in no query (TACTIQL1020), as `tactiql codegen` does not.
