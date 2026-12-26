---
'@tactiql/compiler': patch
'@tactiql/runtime': patch
'@tactiql/cli': patch
---

In development, reading a key that the value of a custom scalar (`JSON`) does not have gives `undefined`, as it does in production. It threw as if the key were a field the query had not asked for. A bundle built with `NODE_ENV=development` (or `tactiql transform` without `NODE_ENV=production`) is told so too, and of the members an app adds to its types of the data, which until now only a dev server's modules were.
