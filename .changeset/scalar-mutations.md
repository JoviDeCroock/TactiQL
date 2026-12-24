---
'@tactiql/compiler': patch
---

A mutation that returns no object (`deleteTodo: Boolean!`), called without saying what it changes, is warning TACTIQL1374: when it succeeds nothing on screen changes and nothing is asked again, so a deleted row stays. Say `{ remove: todo }`, `{ refetch: ['Todo'] }` or `{ refetch: false }`. Until now only a development console message said so, at the first call.
