---
'@tactiql/compiler': patch
'@tactiql/runtime': patch
---

In development, reading a key that the value of a custom scalar (`JSON`) does not have gives `undefined`, as it does in production. It threw as if the key were a field the query had not asked for.
