---
'@tactiql/compiler': patch
---

A function handed to a package's function, `R.filter((todo) => todo.done)`, whose reads are in no query is reported (TACTIQL1020) also where another call of that package has an error.
