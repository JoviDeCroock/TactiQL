---
'@tactiql/compiler': patch
---

`'author' in hit`, `hit.hasOwnProperty('author')` and `Object.hasOwn(hit, 'author')` on query data ask whether the object is of a type that has the field. They were false whenever no other code read the field, with no error, so a search result narrowed with `in` took the wrong branch.
