---
'@tactiql/runtime': patch
---

A query asked again after a mutation is a request of its own. With Graphcache, an answer from the network could be taken for a read of the cache, so that a later `refetch()` waited on it for good; the request could be missing from the request log; and each payload of a response with `<Later>` parts was read once more for every time the cache had read the query again. The `meta` an app puts in the request context stays on it.
