---
'@tactiql/compiler': patch
---

Reads that ended in no query are now fetched or reported: a member added to a copy of the data (`{ ...todo, owner: viewer }`, then `row.owner.name`), functions of one name in several components of a file, and a function given to a library's curried `find`, `map` or `filter`.
