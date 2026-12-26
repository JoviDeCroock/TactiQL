---
'@tactiql/compiler': patch
---

A function another module puts into an exported object through a namespace (`import * as ns`, `export * as ns`, `ns['registry']`, `const { registry } = ns`) or through an object that holds it is seen where the object is read: TACTIQL1055, as for a write to its name. The fields the new function reads were not fetched.
