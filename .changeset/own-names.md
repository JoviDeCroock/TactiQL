---
'@tactiql/compiler': patch
'@tactiql/runtime': patch
'@tactiql/cli': patch
---

A field that the types of a union or interface return with different types (`Run.status: RunStatus!`, `Backfill.status: BulkStatus!`), or one a type makes non-null where its interface does not, is no longer TACTIQL2003. The request asks for each under a key of its own, and the code reads it by its name. `tactiql print` shows the document that is sent. The runtime part (0.5 KB) ships only in apps with such a field.
