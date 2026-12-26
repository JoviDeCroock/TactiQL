---
'@tactiql/compiler': patch
---

Data pushed into a list kept in a record that already has entries is followed: `(byKind[key] ??= []).push(todo)`, `(byKind[key] || (byKind[key] = [])).push(todo)` and `const into = byKind[key]; into.push(todo)` with `byKind = { open: [...todos] }`. What code read of the pushed item was left out of the query without a word. Through a function that hands the list out (`listFor(key).push(todo)`) it is TACTIQL1007.
