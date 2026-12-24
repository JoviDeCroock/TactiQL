---
'@tactiql/compiler': patch
---

A field a component reads under a prop that `cloneElement()` sets is fetched. It was left out of the query when the element itself was written without that prop, with no diagnostic.
