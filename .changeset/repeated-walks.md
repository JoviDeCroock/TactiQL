---
'@tactiql/compiler': patch
---

A cold compile of a large project takes less CPU: a module is walked once for the comparators handed to `memo`, not once for each of its functions, and what an unresolved import may name is looked up once.
