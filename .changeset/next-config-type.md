---
'@tactiql/next': patch
---

`withTactiql()` takes a config typed `NextConfig`, as create-next-app writes it. `next build` failed its type check on it.
