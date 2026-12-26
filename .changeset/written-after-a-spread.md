---
'@tactiql/compiler': patch
---

An object that spreads data and writes some fields after it (`{ ...plain(todo), avatar: todo.avatar() }`) no longer asks
the data for the fields written there. The check refused those that take arguments (TACTIQL1016), and the query fetched
the others for nothing.
