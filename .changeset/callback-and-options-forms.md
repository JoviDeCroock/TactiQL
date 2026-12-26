---
'@tactiql/compiler': patch
---

Three valid programs are no longer refused. A `Map` of functions written `as const` with keys that are names (`new Map([[A, (todo: Todo) => todo.text], [B, ...]] as const)`) and two callbacks written as methods of one nested object (`{ cols: { a(row) { ... }, b(row) { ... } } }`) each get a fragment of their own. `errorsOf()` takes a query whose options have `partial: true` in a spread (`startQuery({ ...base })`) or from a constant. The last value written counts, so `{ partial: true, ...off }`, where `off` is `{ partial: false }`, is TACTIQL1100 now.
