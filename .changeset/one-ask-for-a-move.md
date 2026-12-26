---
'@tactiql/runtime': patch
---

In Preact, a component whose variables change while a mutation has a query of the new variables asked again waits for that request: the query was sent a second time.
