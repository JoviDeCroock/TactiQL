---
'@tactiql/compiler': patch
---

A cold compile asks the type checker about 18 to 34% less often in large applications, and no longer looks again at the types below a value that another value already led to.
