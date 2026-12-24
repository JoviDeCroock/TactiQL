---
'@tactiql/compiler': patch
---

A test's own helpers may take a fixture or make one: `renderWith(ui, fixture: ClientFixture)` and `listFixture(todos: Todo[])` were compile errors (TACTIQL1008, TACTIQL1016).
