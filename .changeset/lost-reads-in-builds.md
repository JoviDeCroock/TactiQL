---
'@tactiql/compiler': patch
---

A production build fails on a read that ends in no query (TACTIQL1020), as `tactiql check` does. It built, and the page read `undefined`.
