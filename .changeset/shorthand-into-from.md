---
'@tactiql/compiler': patch
---

`insert: { into, value }`, `remove: { from, value }` and a subscription's `insert: { into }` and `remove: { from }` compile when the list is written in shorthand, as `into: into` does. The compiled module was not valid JavaScript before.
