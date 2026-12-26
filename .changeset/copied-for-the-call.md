---
'@tactiql/compiler': patch
---

What a callback of `api.query()` uses from around the call is as it was at the call in more forms. An object handed on by `let`, by a default or by `??`, and then read inside, is copied as one named by `const` is. A variable around the call that the callback assigns in a pattern or in the head of a loop (`[first] = rows`, `for (row of rows)`) is assigned, not its copy.
