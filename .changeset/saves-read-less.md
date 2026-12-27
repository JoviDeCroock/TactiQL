---
'@tactiql/compiler': patch
---

A save during development takes less work in a large app: a change inside a function compiles again only the modules that were made from it, not every module that can reach it through imports.
