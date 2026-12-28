---
'@tactiql/compiler': patch
---

A check of a large project is faster where calls spread options that hold no query data (`layout({ ...options, rank })`): the project is no longer searched for the functions such a call may reach.
