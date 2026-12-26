---
'@tactiql/compiler': patch
---

A spread that may write a property leaves what was written before it: `{ todo: first, ...(flag ? { todo: other } : {}) }`, `...(flag && { todo: other })` and the same in the attributes of an element read their fields of both. The fields were missing for the first.
