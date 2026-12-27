---
'@tactiql/compiler': patch
---

`tactiql check` and builds of a whole project look only into the modules query data can be in, which makes them two to three times cheaper in an app where most modules hold none.
