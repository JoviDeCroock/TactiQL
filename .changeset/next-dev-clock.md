---
'@tactiql/runtime': patch
---

`next dev` with Cache Components no longer stops a page that fetches with "encountered unstable value `Date.now()`": on a server, urql's debug events are not sent.
