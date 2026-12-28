---
'@tactiql/compiler': patch
---

`tactiql check` analyzes only the modules query data can be in, which takes about half the work in an app where most modules hold none. An app that passes on a function that returns query data has every module analyzed, as before.
