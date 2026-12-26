---
'@tactiql/runtime': patch
---

After `resetHydration()` a test can hydrate the same server response again: whether the client of the page before was garbage collected no longer decides if its queries are asked again.
