---
'@tactiql/runtime': patch
---

A refetch, a poll or a query asked again after a mutation keeps the objects that did not change: a `memo` row whose data is the same does not render again.
