---
'@tactiql/compiler': patch
---

`todo.comments.bind(todo)`, `.call(todo, …)` and `.apply(…)` on a field with optional arguments are error TACTIQL1002: they passed the type check and failed at run time. Its advice no longer suggests one of them.
