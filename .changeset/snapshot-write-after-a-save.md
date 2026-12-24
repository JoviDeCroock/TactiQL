---
'@tactiql/compiler': patch
---

In an app with a mutation, a dev server that keeps the operations snapshot no longer analyses every module after each save to write it: 44 ms instead of 1.35 s in an app of 300 modules.
