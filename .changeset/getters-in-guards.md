---
'@tactiql/compiler': patch
---

A guard that runs a getter your code reads by key (`box['open']`, `const { open } = box`) is no longer sent as a variable of the query, in `api.query()` and in definitions. The getter ran once more than your code says, and the two answers could differ, so a field could be missing.
