---
'@tactiql/runtime': patch
---

- With Graphcache and `@inContext`-like operation directives, a mutation sent with other values no longer makes each later mutation send an extra query, and `isRefreshing()` goes back to `false`.
- `api.watch()` no longer shows data from before `update(null)` while the next argument loads.
- `mockClient()` keeps the first part's fields of a list that a deferred part also selects from.
