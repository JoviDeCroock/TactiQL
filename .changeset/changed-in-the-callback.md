---
'@tactiql/compiler': patch
---

A variable the function of `api.query()` changes before it reads it is no longer sent as it was before: `n = 3; return query.todos({ limit: n })` is TACTIQL1004, and a field behind a changed guard is always fetched. A half-written `const n = n` in that function no longer ends the compiler with a stack overflow.
