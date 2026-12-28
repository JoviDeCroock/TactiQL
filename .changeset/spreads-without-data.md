---
'@tactiql/compiler': patch
---

A check of a large project is faster: the project is no longer searched for the functions a call may reach where nothing the call is given, or nothing the function is typed to take, can hold query data (`layout({ ...options, rank })`).
