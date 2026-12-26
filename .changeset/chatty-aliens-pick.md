---
"@tactiql/runtime": patch
---

The optional rejectPartialQueries exchange keeps a failed query from writing a false null to Graphcache when the client rejects partial data.
